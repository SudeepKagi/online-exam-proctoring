'use strict'

const crypto = require('crypto')
const { z } = require('zod')
const { prisma } = require('../../infra/postgres/client')
const { logger } = require('../../shared/logging')
const { ROLES, normalizeRole } = require('../../shared/roles')
const { BoundedLruCache } = require('../../infra/redis/lruCache')
const {
  generateExamQuestions,
  estimateSupportedQuestions,
  probeAiAvailability,
  regenerateSingleQuestion,
  getAiProviderInfo
} = require('./ai.generator')
const { aiJobsService } = require('./ai.jobs.service')
const { invigilatorService } = require('./invigilator.service')

const aiIdempotencyCache = new BoundedLruCache({ maxEntries: 500, defaultTtlMs: 30 * 1000 })
const aiInflightPromises = new Map()

const generateQuestionsBodySchema = z.object({
  topic: z.string().trim().min(2, 'Topic must be at least 2 characters').max(200, 'Topic cannot exceed 200 characters'),
  syllabusText: z.string().max(50000, 'Syllabus excerpt cannot exceed 50,000 characters').optional().default(''),
  difficulty: z.enum(['EASY', 'MEDIUM', 'HARD', 'MIXED']).optional().default('MEDIUM'),
  count: z.coerce.number().int().min(1, 'Count must be at least 1').max(50, 'Maximum 50 questions can be generated at once').optional().default(5),
  language: z.string().trim().min(2).max(40).optional().default('English')
})

const uuidSchema = z.string().uuid('Invalid exam identifier')

async function checkAiPreflight(req, res, next) {
  try {
    const probe = await probeAiAvailability()
    const info = getAiProviderInfo()
    return res.status(probe.ok ? 200 : 503).json({
      ...probe,
      ...info
    })
  } catch (err) {
    next(err)
  }
}

async function regenerateQuestion(req, res, next) {
  try {
    const { excerpt, sourcePage, difficulty, topic, optionsPerQuestion } = req.body || {}
    if (!excerpt || excerpt.length < 15) {
      return res.status(400).json({
        error: { message: 'Supporting excerpt of at least 15 characters is required' }
      })
    }
    const question = await regenerateSingleQuestion({
      excerpt,
      sourcePage: sourcePage || 1,
      difficulty: difficulty || 'MEDIUM',
      topic: topic || 'General',
      optionsPerQuestion: optionsPerQuestion || 4
    })
    return res.status(200).json({
      status: 'success',
      question
    })
  } catch (err) {
    next(err)
  }
}

async function generateBatch(req, res, next) {
  const startTimeMs = Date.now()
  try {
    const bodyCheck = generateQuestionsBodySchema.safeParse(req.body || {})
    if (!bodyCheck.success) {
      return res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: bodyCheck.error.issues?.[0]?.message || 'Invalid AI generation parameters',
        details: bodyCheck.error.issues
      })
    }
    const { topic, syllabusText, difficulty, count, language } = bodyCheck.data
    const existingQuestions = Array.isArray(req.body?.existingQuestions) ? req.body.existingQuestions : []

    const abortController = new AbortController()
    const onClose = () => {
      if (!res.writableEnded) abortController.abort()
    }
    res.on('close', onClose)

    try {
      const result = await generateExamQuestions({
        topic,
        syllabusText,
        difficulty,
        count,
        language,
        existingQuestions,
        dedupeAgainstExisting: true,
        signal: abortController.signal
      })
      if (!result.questions || result.questions.length === 0) {
        return res.status(422).json({
          code: 'AI_NO_VALID_QUESTIONS',
          message: 'No valid unique questions could be generated for that topic/input.',
          details: []
        })
      }
      logger.info({
        action: 'AI_WIZARD_BATCH_GENERATED',
        userId: req.user?.id,
        topic,
        count: result.questions.length,
        source: result.source,
        latencyMs: Date.now() - startTimeMs
      }, 'Audit log: AI wizard batch generation')
      return res.status(200).json({
        status: 'success',
        source: result.source,
        mode: result.mode,
        count: result.questions.length,
        rejectedCount: result.rejectedCount || 0,
        partialSuccess: Boolean(result.partialSuccess),
        warning: result.honestyNote || null,
        questions: result.questions
      })
    } finally {
      res.off('close', onClose)
    }
  } catch (err) {
    if (err.code === 'AI_REQUEST_ABORTED' || err.status === 499) {
      if (!res.headersSent) {
        return res.status(499).json({ code: 'AI_REQUEST_ABORTED', message: 'Question generation was cancelled.', details: [] })
      }
      return
    }
    if (err.status && err.code) {
      return res.status(err.status).json({ code: err.code, message: err.message, details: [] })
    }
    next(err)
  }
}

async function generateQuestions(req, res, next) {
  const startTimeMs = Date.now()
  try {
    const idCheck = uuidSchema.safeParse(req.params?.id)
    if (!idCheck.success) {
      return res.status(400).json({
        code: 'INVALID_EXAM_ID',
        message: 'Invalid examination identifier',
        details: idCheck.error.issues
      })
    }
    const examId = idCheck.data

    const bodyCheck = generateQuestionsBodySchema.safeParse(req.body || {})
    if (!bodyCheck.success) {
      return res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: bodyCheck.error.issues?.[0]?.message || 'Invalid AI generation parameters',
        details: bodyCheck.error.issues
      })
    }
    const { topic, syllabusText, difficulty, count, language } = bodyCheck.data

    const exam = await prisma.exam.findUnique({
      where: { id: examId },
      select: {
        id: true,
        createdById: true,
        questions: { select: { questionText: true } }
      }
    })
    if (!exam) {
      return res.status(404).json({ code: 'EXAM_NOT_FOUND', message: 'Exam not found', details: [] })
    }
    const normRole = normalizeRole(req.user?.role)
    if (normRole !== ROLES.ADMIN && exam.createdById !== req.user?.id) {
      return res.status(403).json({ code: 'FORBIDDEN', message: 'You do not have permission to generate questions for this exam', details: [] })
    }

    const explicitIdempotencyKey = String(req.headers['idempotency-key'] || '').trim()
    const payloadHash = crypto
      .createHash('sha256')
      .update(JSON.stringify({ examId, userId: req.user?.id, topic, syllabusText, difficulty, count, language }))
      .digest('hex')
      .slice(0, 24)
    const cacheKey = explicitIdempotencyKey
      ? `idem:${req.user?.id}:${examId}:${explicitIdempotencyKey}`
      : `inflight:${req.user?.id}:${payloadHash}`

    if (explicitIdempotencyKey) {
      const cached = aiIdempotencyCache.get(cacheKey)
      if (cached) {
        return res.status(200).json({ ...cached, deduplicated: true })
      }
    }

    const abortController = new AbortController()
    const onClose = () => {
      if (!res.writableEnded) abortController.abort()
    }
    res.on('close', onClose)

    try {
      let runPromise = aiInflightPromises.get(cacheKey)
      if (!runPromise) {
        runPromise = (async () => {
          const result = await generateExamQuestions({
            topic,
            syllabusText,
            difficulty,
            count,
            language,
            existingQuestions: exam.questions || [],
            dedupeAgainstExisting: true,
            signal: abortController.signal
          })
          return {
            status: 'success',
            source: result.source,
            mode: result.mode,
            requestedCount: count,
            count: result.questions.length,
            rejectedCount: result.rejectedCount || 0,
            partialSuccess: Boolean(result.partialSuccess),
            warning: result.honestyNote || null,
            questions: result.questions
          }
        })()
        aiInflightPromises.set(cacheKey, runPromise)
      }

      const responsePayload = await runPromise
      aiInflightPromises.delete(cacheKey)

      if (responsePayload.count === 0) {
        return res.status(422).json({
          code: 'AI_NO_VALID_QUESTIONS',
          message: 'No unique valid questions could be synthesized for that topic/input. Try broadening the topic or adding questions manually.',
          details: []
        })
      }

      if (explicitIdempotencyKey) {
        aiIdempotencyCache.set(cacheKey, responsePayload)
      }

      logger.info({
        action: 'AI_QUESTIONS_GENERATED',
        userId: req.user?.id,
        examId,
        topic,
        difficulty,
        language,
        requestedCount: count,
        returnedCount: responsePayload.count,
        rejectedCount: responsePayload.rejectedCount,
        source: responsePayload.source,
        mode: responsePayload.mode,
        latencyMs: Date.now() - startTimeMs
      }, 'Audit log: AI question generation')

      return res.status(200).json(responsePayload)
    } finally {
      aiInflightPromises.delete(cacheKey)
      res.off('close', onClose)
    }
  } catch (err) {
    if (err.code === 'AI_REQUEST_ABORTED' || err.status === 499) {
      if (!res.headersSent) {
        return res.status(499).json({ code: 'AI_REQUEST_ABORTED', message: 'Question generation was cancelled.', details: [] })
      }
      return
    }
    if (err.status && err.code) {
      return res.status(err.status).json({ code: err.code, message: err.message, details: [] })
    }
    next(err)
  }
}

async function estimateAiCapacity(req, res, next) {
  try {
    const { text } = req.body || {}
    const estimation = estimateSupportedQuestions(text || '')
    return res.status(200).json({
      status: 'success',
      ...estimation
    })
  } catch (err) {
    next(err)
  }
}

async function startAiJob(req, res, next) {
  try {
    const { examWizardService } = require('./exam.wizard.service')
    const { pdfBase64, fileName, settings = {} } = req.body || {}
    const fileBuffer = req.file?.buffer

    // Extract text from PDF buffer or base64
    const extracted = await examWizardService.extractPdfText({
      pdfBase64,
      pdfBuffer: fileBuffer
    })

    const job = await aiJobsService.startGenerationJob({
      creatorId: req.user?.id,
      extractedText: extracted.text,
      pageCount: extracted.totalPages || 1,
      pages: extracted.pages || [],
      fileName: fileName || req.file?.originalname || 'StudyMaterial.pdf',
      settings
    })

    return res.status(202).json({
      status: 'accepted',
      ...job
    })
  } catch (err) {
    next(err)
  }
}

async function getAiJob(req, res, next) {
  try {
    const job = aiJobsService.getJob(req.params.jobId, req.user?.id)
    return res.status(200).json({ status: 'success', job })
  } catch (err) {
    next(err)
  }
}

async function cancelAiJob(req, res, next) {
  try {
    const result = aiJobsService.cancelJob(req.params.jobId, req.user?.id)
    return res.status(200).json({ status: 'success', ...result })
  } catch (err) {
    next(err)
  }
}

async function retryAiJob(req, res, next) {
  try {
    const result = aiJobsService.retryJob(req.params.jobId, req.user?.id)
    return res.status(200).json({ status: 'success', ...result })
  } catch (err) {
    next(err)
  }
}

async function generateInvigilator(req, res, next) {
  try {
    const invigilator = await invigilatorService.generateInvigilatorForExam(req.params.id, req.body)
    return res.status(201).json({ status: 'success', invigilator })
  } catch (err) {
    next(err)
  }
}

async function listInvigilators(req, res, next) {
  try {
    const invigilators = await invigilatorService.listExamInvigilators(req.params.id)
    return res.status(200).json({ status: 'success', invigilators })
  } catch (err) {
    next(err)
  }
}

async function removeInvigilator(req, res, next) {
  try {
    await invigilatorService.removeInvigilatorFromExam(req.params.id, req.params.userId)
    return res.status(200).json({ status: 'success', message: 'Invigilator unassigned' })
  } catch (err) {
    next(err)
  }
}

async function generateFromPdf(req, res, next) {
  try {
    const { examWizardService } = require('./exam.wizard.service')
    const {
      pdfBase64,
      fileName,
      count,
      difficulty,
      difficultySplit,
      focus,
      optionsPerQuestion,
      allowMultiple,
      language,
      explanations,
      avoidDuplicates,
      isExtractMode,
      topicHint
    } = req.body || {}
    const fileBuffer = req.file?.buffer
    const result = await examWizardService.generateFromPdf({
      pdfBase64,
      pdfBuffer: fileBuffer,
      fileName: fileName || req.file?.originalname,
      count: count || 10,
      difficulty: difficulty || 'MEDIUM',
      difficultySplit,
      focus,
      optionsPerQuestion,
      allowMultiple,
      language,
      explanations,
      avoidDuplicates,
      isExtractMode,
      topicHint,
      creatorId: req.user?.id
    })
    return res.status(200).json(result)
  } catch (err) {
    next(err)
  }
}

async function publishWizard(req, res, next) {
  try {
    const { examWizardService } = require('./exam.wizard.service')
    const result = await examWizardService.publishWizard(req.user?.id, req.body, req.user?.role)
    return res.status(201).json({ status: 'success', ...result })
  } catch (err) {
    next(err)
  }
}

async function getDraft(req, res, next) {
  try {
    const { examDraftService } = require('./exam.draft.service')
    const draft = await examDraftService.getDraft(req.user?.id)
    return res.status(200).json({ status: 'success', draft })
  } catch (err) {
    next(err)
  }
}

async function saveDraft(req, res, next) {
  try {
    const { examDraftService } = require('./exam.draft.service')
    const draft = await examDraftService.saveDraft(req.user?.id, req.body)
    return res.status(200).json({ status: 'success', draft })
  } catch (err) {
    next(err)
  }
}

async function deleteDraft(req, res, next) {
  try {
    const { examDraftService } = require('./exam.draft.service')
    await examDraftService.deleteDraft(req.user?.id)
    return res.status(200).json({ status: 'success', deleted: true })
  } catch (err) {
    next(err)
  }
}

async function getInstitutionSebStatus(req, res, next) {
  try {
    const { getInstitutionSebState } = require('../seb/seb.service')
    const state = await getInstitutionSebState({ bypassCache: req.query?.refresh === 'true' })
    return res.status(200).json({
      configured: state.configured,
      keyPresent: state.keyPresent,
      filePresent: state.filePresent,
      lastVerifiedAt: state.lastVerifiedAt,
      requestedMode: state.requestedMode,
      effectiveMode: state.effectiveMode,
      enforcementReason: state.enforcementReason,
      publicOrigin: state.publicOrigin
    })
  } catch (err) {
    next(err)
  }
}

module.exports = {
  generateQuestions,
  estimateAiCapacity,
  startAiJob,
  getAiJob,
  cancelAiJob,
  retryAiJob,
  generateInvigilator,
  listInvigilators,
  removeInvigilator,
  generateFromPdf,
  publishWizard,
  getDraft,
  saveDraft,
  deleteDraft,
  getInstitutionSebStatus,
  checkAiPreflight,
  regenerateQuestion,
  generateBatch
}
