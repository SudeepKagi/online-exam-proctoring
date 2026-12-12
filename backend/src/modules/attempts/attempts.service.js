const attemptsSql = require('./attempts.sql')
const examsSql = require('../exams/exams.sql')
const { toExamDto } = require('../exams/exams.service')
const { prisma } = require('../../infra/postgres/client')
const { socketEmitter } = require('../../infra/websocket/emitter')
const { ROLES, normalizeRole } = require('../../shared/roles')
const { logger: _logger } = require('../../shared/logging')
const { ATTEMPT_STATUS, TERMINAL_STATES, ALLOWED_TRANSITIONS } = require('./attempts.constants')

function computeResultReleaseState(exam, role, serverNow = new Date()) {
  const normRole = normalizeRole(role)
  const releaseAt = exam?.endTime ? new Date(exam.endTime).toISOString() : null
  const isStaff = normRole === ROLES.FACULTY || normRole === ROLES.ADMIN
  if (isStaff) {
    return { resultsReleased: true, releaseAt, serverTime: serverNow.toISOString() }
  }
  // Authoritative Student Rule: results remain locked until exam.endTime passes on server clock
  const pConfig = exam?.proctoringConfig || {}
  const resultsReleased = exam?.endTime
    ? serverNow >= new Date(exam.endTime)
    : Boolean(pConfig.resultsReleased)
  return { resultsReleased, releaseAt, serverTime: serverNow.toISOString() }
}

function sanitizeAttemptForStudent(attempt, resultsReleased) {
  if (!attempt || typeof attempt !== 'object') return attempt
  const safe = { ...attempt }
  if (!resultsReleased) {
    delete safe.score
  }
  return safe
}

function httpErr(msg, status = 400, code = null, extra = {}) {
  const err = new Error(msg)
  err.status = status
  if (code) err.code = code
  Object.assign(err, extra)
  return err
}

class AttemptService {
  async getReadiness(examId, studentId) {
    const exam = await examsSql.findExamById(examId)
    if (!exam) throw httpErr('Exam not found', 404)

    if (!['PUBLISHED', 'ACTIVE'].includes(exam.status)) {
      throw httpErr('Exam is not published yet', 403, 'EXAM_NOT_PUBLISHED')
    }
    if (['ENDED', 'EVALUATED'].includes(exam.status)) throw httpErr('Exam session has closed', 403)

    let attempt = await attemptsSql.findAttemptByExamAndStudent(examId, studentId)
    if (!attempt) attempt = await attemptsSql.createOrGetReadinessAttempt(examId, studentId)
    return attempt
  }

  async startAttempt(examId, studentId) {
    const exam = await examsSql.findExamById(examId)
    if (!exam) throw httpErr('Exam not found', 404)

    if (!['PUBLISHED', 'ACTIVE'].includes(exam.status)) {
      throw httpErr('Exam is not published yet', 403, 'EXAM_NOT_PUBLISHED')
    }

    const now = new Date()
    if (exam.startTime && now < new Date(exam.startTime)) throw httpErr('Exam is not open yet', 403, 'EXAM_NOT_OPEN')
    if (exam.endTime && now > new Date(exam.endTime)) throw httpErr('Exam window has ended', 403, 'EXAM_ENDED')

    let attempt = await attemptsSql.findAttemptByExamAndStudent(examId, studentId)
    if (!attempt) attempt = await attemptsSql.createOrGetReadinessAttempt(examId, studentId)

    if (['SUBMITTED', 'TIMED_OUT', 'TERMINATED'].includes(attempt.status)) {
      throw httpErr('Attempt is already finalized', 409, 'ATTEMPT_ALREADY_FINALIZED')
    }

    // Phase 2: Server-authoritative Identity Gate
    // Refuse start attempt unless identity is MATCH or invigilator-approved for that exam
    const isIdentityRequired = Boolean(
      exam.proctoringConfig?.identityCheck ||
      exam.proctoringConfig?.cameraRequired ||
      exam.proctoringConfig?.sebRequired ||
      process.env.REQUIRE_IDENTITY_VERIFICATION === 'true'
    )

    if (isIdentityRequired && attempt.status === 'NOT_STARTED') {
      const isIdentityApproved = Boolean(
        attempt.faceVerified ||
        attempt.faceStatus === 'MATCH' ||
        attempt.faceStatus === 'APPROVED' ||
        attempt.invigilatorApproved
      )
      if (!isIdentityApproved) {
        throw httpErr('Identity verification required. Complete photo pre-check or request invigilator approval.', 403, 'IDENTITY_NOT_VERIFIED')
      }
    }

    if (attempt.status === 'NOT_STARTED') {
      attempt = await attemptsSql.startAttempt(attempt.id, exam.duration || exam.durationMinutes, exam.endTime)
    }

    try {
      const studentInfo = await prisma.user.findUnique({
        where: { id: studentId },
        select: { fullName: true, email: true, institutionId: true }
      }).catch(() => null)
      const payload = {
        examId,
        attemptId: attempt.id,
        studentId,
        studentName: studentInfo?.fullName || studentInfo?.email || 'Student',
        institutionId: studentInfo?.institutionId || '—',
        attemptStatus: attempt.status || 'IN_PROGRESS',
        violationCount: attempt.violationCount || 0,
        faceStatus: attempt.faceStatus || null,
        faceVerified: Boolean(attempt.faceVerified),
        invigilatorApproved: Boolean(attempt.invigilatorApproved),
        lastActiveAt: attempt.startedAt || new Date().toISOString()
      }
      socketEmitter.emitToInvigilators(examId, 'student:started', payload)
      socketEmitter.emitToInvigilators(examId, 'attempt:updated', payload)
    } catch (_) {}

    const questions = await examsSql.getQuestionsByExamId(examId, false)
    const answers = await attemptsSql.getAttemptAnswers(attempt.id)

    return {
      attempt,
      exam: toExamDto(exam, { role: 'STUDENT', id: studentId }),
      questions,
      answers: answers || []
    }
  }

  async getAttemptState(attemptId, userId, role) {
    let attempt = await attemptsSql.findAttemptById(attemptId)
    if (!attempt) {
      const err = new Error('Attempt not found')
      err.status = 404
      throw err
    }

    if (normalizeRole(role) === ROLES.STUDENT && attempt.studentId !== userId) {
      const err = new Error('Access denied to this attempt')
      err.status = 403
      throw err
    }

    const serverNow = new Date()
    if (attempt.status === 'IN_PROGRESS' && attempt.expiresAt && serverNow > new Date(attempt.expiresAt)) {
      const claimed = await prisma.examAttempt.updateMany({
        where: { id: attemptId, status: 'IN_PROGRESS' },
        data: { status: 'TIMED_OUT' }
      })
      if (claimed.count > 0) {
        await attemptsSql.submitAndGradeAttempt(attemptId, { targetStatus: 'TIMED_OUT', submittedAt: serverNow })
      }
      attempt = await attemptsSql.findAttemptById(attemptId)
    }

    const examForRelease = attempt.exam || (attempt.examId ? await examsSql.findExamById(attempt.examId) : null)
    const releaseState = computeResultReleaseState(examForRelease, role, serverNow)
    const isStudent = normalizeRole(role) === ROLES.STUDENT
    const safeAttempt = isStudent ? sanitizeAttemptForStudent(attempt, releaseState.resultsReleased) : attempt
    if (safeAttempt && isStudent) {
      safeAttempt.resultsReleaseAt = releaseState.releaseAt
      safeAttempt.resultsReleased = releaseState.resultsReleased
      safeAttempt.serverTime = releaseState.serverTime
    }

    const answers = await attemptsSql.getAttemptAnswers(attemptId)
    return { attempt: safeAttempt, answers: answers || [], ...releaseState }
  }

  async saveAnswer(attemptId, studentId, questionId, selectedOptionIndex, isBookmarked) {
    const attempt = await attemptsSql.findAttemptById(attemptId)
    if (!attempt) {
      throw httpErr('Attempt not found', 404)
    }

    if (attempt.studentId !== studentId) {
      throw httpErr('Unauthorized attempt mutation', 403)
    }

    // Phase 2 C.1: Remove automated termination by violation count.
    // Only manual invigilator or admin termination can terminate an attempt.
    if (attempt.status === 'TERMINATED') {
      throw httpErr('Attempt has been terminated by invigilator.', 409, 'ATTEMPT_TERMINATED')
    }

    if (attempt.status === 'SUSPENDED') {
      throw httpErr('Exam attempt is suspended by invigilator.', 409, 'ATTEMPT_SUSPENDED')
    }

    if (attempt.status !== 'IN_PROGRESS') {
      throw httpErr(`Attempt is not active (current status: ${attempt.status})`, 409, 'ATTEMPT_NOT_ACTIVE')
    }

    const serverNow = new Date()
    if (attempt.expiresAt && serverNow > new Date(attempt.expiresAt)) {
      const claimed = await prisma.examAttempt.updateMany({
        where: { id: attemptId, status: 'IN_PROGRESS' },
        data: { status: 'TIMED_OUT' }
      })
      if (claimed.count > 0) {
        await attemptsSql.submitAndGradeAttempt(attemptId, { targetStatus: 'TIMED_OUT', submittedAt: serverNow })
      }
      throw httpErr('Exam attempt duration has expired', 409, 'ATTEMPT_EXPIRED')
    }

    return attemptsSql.upsertAnswer(attemptId, questionId, selectedOptionIndex, isBookmarked)
  }

  async batchSaveAnswers(attemptId, studentId, answersInput = []) {
    let list = []
    if (Array.isArray(answersInput)) {
      list = answersInput
    } else if (answersInput && typeof answersInput === 'object') {
      list = Object.entries(answersInput).map(([qId, val]) => ({
        questionId: qId,
        selectedOptionIndex: typeof val === 'object' ? val?.selectedOptionIndex : val,
        isBookmarked: typeof val === 'object' ? Boolean(val?.isBookmarked) : false
      }))
    }
    const results = []
    for (const item of list) {
      if (item && item.questionId) {
        const res = await this.saveAnswer(attemptId, studentId, item.questionId, item.selectedOptionIndex, item.isBookmarked)
        results.push(res)
      }
    }
    return results
  }

  async submitAttempt(attemptId, studentId) {
    const attempt = await attemptsSql.findAttemptById(attemptId)
    if (!attempt) {
      throw httpErr('Attempt not found', 404)
    }

    if (attempt.studentId !== studentId) {
      throw httpErr('Unauthorized attempt submission', 403)
    }

    if (attempt.status === 'SUSPENDED') {
      throw httpErr('Cannot submit a suspended attempt.', 409, 'ATTEMPT_SUSPENDED')
    }

    if (attempt.status === 'TERMINATED') {
      throw httpErr('Attempt has been terminated by invigilator.', 409, 'ATTEMPT_TERMINATED')
    }

    if (attempt.status === 'SUBMITTED' || attempt.status === 'TIMED_OUT') {
      const examForRelease = attempt.exam || (attempt.examId ? await examsSql.findExamById(attempt.examId) : null)
      const releaseState = computeResultReleaseState(examForRelease, ROLES.STUDENT, new Date())
      return {
        attempt: sanitizeAttemptForStudent(attempt, releaseState.resultsReleased),
        alreadySubmitted: true,
        resultsReleaseAt: releaseState.releaseAt,
        resultsReleased: releaseState.resultsReleased,
        serverTime: releaseState.serverTime
      }
    }

    const serverNow = new Date()
    const isExpired = Boolean(attempt.expiresAt && serverNow > new Date(attempt.expiresAt))
    const finalStatus = isExpired ? 'TIMED_OUT' : 'SUBMITTED'

    const claimed = await prisma.examAttempt.updateMany({
      where: { id: attemptId, status: 'IN_PROGRESS' },
      data: { status: finalStatus }
    })

    if (claimed.count === 0) {
      const latest = await attemptsSql.findAttemptById(attemptId)
      const releaseState = computeResultReleaseState(latest?.exam || attempt.exam, ROLES.STUDENT, serverNow)
      return {
        attempt: sanitizeAttemptForStudent(latest, releaseState.resultsReleased),
        alreadySubmitted: true,
        resultsReleaseAt: releaseState.releaseAt,
        resultsReleased: releaseState.resultsReleased,
        serverTime: releaseState.serverTime
      }
    }

    const gradedAttempt = await attemptsSql.submitAndGradeAttempt(attemptId, {
      targetStatus: finalStatus,
      submittedAt: serverNow
    })

    try {
      const submitPayload = {
        examId: gradedAttempt.examId,
        attemptId,
        studentId,
        status: finalStatus,
        attemptStatus: finalStatus,
        score: gradedAttempt.score,
        lastActiveAt: serverNow.toISOString()
      }
      socketEmitter.emitToInvigilators(gradedAttempt.examId, 'student:submitted', submitPayload)
      socketEmitter.emitToInvigilators(gradedAttempt.examId, 'attempt:updated', submitPayload)
    } catch (_) {}

    const examForRelease = attempt.exam || (attempt.examId ? await examsSql.findExamById(attempt.examId) : null)
    const releaseState = computeResultReleaseState(examForRelease, ROLES.STUDENT, serverNow)
    return {
      attempt: sanitizeAttemptForStudent(gradedAttempt, releaseState.resultsReleased),
      alreadySubmitted: false,
      expiredAutoSubmitted: isExpired,
      resultsReleaseAt: releaseState.releaseAt,
      resultsReleased: releaseState.resultsReleased,
      serverTime: releaseState.serverTime
    }
  }

  async suspendAttempt(attemptId, invigilatorId, reason = 'Administrative suspension') {
    const { suspendAttempt } = require('./attempts.invigilator')
    return suspendAttempt(attemptId, invigilatorId, reason)
  }

  async resumeAttempt(attemptId, invigilatorId) {
    const { resumeAttempt } = require('./attempts.invigilator')
    return resumeAttempt(attemptId, invigilatorId)
  }

  async terminateAttempt(attemptId, invigilatorId, reason = 'Invigilator termination') {
    const { terminateAttempt } = require('./attempts.invigilator')
    return terminateAttempt(attemptId, invigilatorId, reason)
  }

  async autoSubmitExpiredAttempts() {
    const { autoSubmitExpiredAttempts } = require('./attempts.invigilator')
    return autoSubmitExpiredAttempts()
  }

  async approveIdentity(attemptId, invigilatorId) {
    const attempt = await attemptsSql.findAttemptById(attemptId)
    if (!attempt) throw httpErr('Attempt not found', 404)
    const updated = await attemptsSql.approveAttemptIdentity(attemptId, invigilatorId)
    const idPayload = {
      examId: attempt.examId,
      attemptId,
      studentId: attempt.studentId,
      attemptStatus: attempt.status || 'NOT_STARTED',
      status: 'APPROVED',
      faceStatus: 'APPROVED',
      faceVerified: true,
      invigilatorApproved: true
    }
    socketEmitter.emitToInvigilators(attempt.examId, 'attempt:identity_updated', idPayload)
    socketEmitter.emitToInvigilators(attempt.examId, 'attempt:updated', idPayload)
    return updated
  }

  async rejectIdentity(attemptId, invigilatorId) {
    const attempt = await attemptsSql.findAttemptById(attemptId)
    if (!attempt) throw httpErr('Attempt not found', 404)
    const updated = await attemptsSql.rejectAttemptIdentity(attemptId, invigilatorId)
    const idPayload = {
      examId: attempt.examId,
      attemptId,
      studentId: attempt.studentId,
      attemptStatus: attempt.status || 'NOT_STARTED',
      status: 'REJECTED',
      faceStatus: 'REJECTED',
      faceVerified: false,
      invigilatorApproved: false
    }
    socketEmitter.emitToInvigilators(attempt.examId, 'attempt:identity_updated', idPayload)
    socketEmitter.emitToInvigilators(attempt.examId, 'attempt:updated', idPayload)
    return updated
  }

  async getAttemptResults(attemptId, userId, role) {
    if (!attemptId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(attemptId)) {
      throw httpErr('Attempt not found', 404, 'ATTEMPT_NOT_FOUND')
    }
    const attempt = await prisma.examAttempt.findUnique({
      where: { id: attemptId },
      include: {
        exam: {
          include: {
            questions: {
              orderBy: { displayOrder: 'asc' }
            }
          }
        },
        student: {
          select: {
            id: true,
            fullName: true,
            email: true,
            institutionId: true
          }
        },
        answers: true
      }
    })

    if (!attempt) {
      throw httpErr('Attempt not found', 404)
    }

    const normRole = normalizeRole(role)
    if (normRole === ROLES.STUDENT && attempt.studentId !== userId) {
      throw httpErr('Access denied to this attempt', 403)
    }

    if (normRole === ROLES.FACULTY && attempt.exam.createdById !== userId) {
      const assignment = await prisma.examAssignment.findFirst({
        where: { examId: attempt.examId, userId }
      })
      if (!assignment) {
        throw httpErr('Access denied to this attempt', 403)
      }
    }

    if (!['SUBMITTED', 'TIMED_OUT', 'TERMINATED'].includes(attempt.status)) {
      throw httpErr('Attempt results are not finalized yet', 400, 'ATTEMPT_NOT_FINALIZED')
    }

    const exam = attempt.exam
    const questions = exam.questions || []
    const totalMarks = questions.reduce((sum, q) => sum + (Number(q.marks) || 1), 0)
    const passingMarks = exam.passingMarks || Math.round(totalMarks * 0.4)
    const score = Number(attempt.score) || 0
    const percentage = totalMarks > 0 ? Math.round((score / totalMarks) * 100) : 0
    const isPassed = score >= passingMarks

    const serverNow = new Date()
    const releaseState = computeResultReleaseState(exam, role, serverNow)
    const resultsReleased = releaseState.resultsReleased

    const answerMap = new Map((attempt.answers || []).map(a => [a.questionId, a]))
    const attemptedCount = attempt.answers?.filter(a => a.selectedOptionIndex !== null && a.selectedOptionIndex !== undefined).length || 0

    let questionReview = null
    let releaseNotice = null

    if (resultsReleased) {
      questionReview = questions.map((q, idx) => {
        const studentAns = answerMap.get(q.id)
        const selected = studentAns?.selectedOptionIndex ?? null
        const isCorrect = selected === q.correctOptionIndex
        let scoreAwarded = 0
        if (selected !== null) {
          scoreAwarded = isCorrect ? Number(q.marks || 1) : -Math.abs(Number(q.negativeMarks || 0))
        }

        let parsedOptions = q.options
        if (typeof parsedOptions === 'string') {
          try { parsedOptions = JSON.parse(parsedOptions) } catch (_) {}
        }
        if (parsedOptions && typeof parsedOptions === 'object' && !Array.isArray(parsedOptions) && Array.isArray(parsedOptions.options)) {
          parsedOptions = parsedOptions.options
        }

        return {
          id: q.id,
          questionNumber: idx + 1,
          questionText: q.questionText,
          options: parsedOptions,
          marks: Number(q.marks) || 1,
          negativeMarks: Number(q.negativeMarks) || 0,
          selectedOptionIndex: selected,
          correctOptionIndex: q.correctOptionIndex,
          isCorrect,
          scoreAwarded
        }
      })
    } else {
      releaseNotice = exam.endTime
        ? `Results will be available after the examination window closes on ${new Date(exam.endTime).toLocaleString()}.`
        : 'Results will be released by your instructor.'
    }

    if (!resultsReleased) {
      return {
        attempt: {
          id: attempt.id,
          status: attempt.status,
          startedAt: attempt.startedAt,
          submittedAt: attempt.submittedAt
        },
        exam: {
          id: exam.id,
          title: exam.title,
          courseCode: exam.courseCode,
          durationMinutes: exam.durationMinutes,
          startTime: exam.startTime,
          endTime: exam.endTime
        },
        student: {
          fullName: attempt.student?.fullName,
          institutionId: attempt.student?.institutionId
        },
        resultsReleased: false,
        releaseAt: releaseState.releaseAt,
        serverTime: releaseState.serverTime,
        releaseNotice,
        questions: null
      }
    }

    return {
      attempt: {
        id: attempt.id,
        status: attempt.status,
        score,
        totalMarks,
        passingMarks,
        percentage,
        isPassed,
        startedAt: attempt.startedAt,
        submittedAt: attempt.submittedAt,
        questionsCount: questions.length,
        attemptedCount,
        unattemptedCount: Math.max(0, questions.length - attemptedCount)
      },
      exam: {
        id: exam.id,
        title: exam.title,
        courseCode: exam.courseCode,
        durationMinutes: exam.durationMinutes,
        startTime: exam.startTime,
        endTime: exam.endTime
      },
      student: {
        fullName: attempt.student?.fullName,
        institutionId: attempt.student?.institutionId
      },
      resultsReleased: true,
      releaseAt: releaseState.releaseAt,
      serverTime: releaseState.serverTime,
      releaseNotice: null,
      questions: questionReview
    }
  }

  async getStudentExamResult(examId, studentId) {
    const attempt = await attemptsSql.findAttemptByExamAndStudent(examId, studentId)
    if (!attempt) {
      throw httpErr('No examination attempt found for this exam', 404)
    }
    return this.getAttemptResults(attempt.id, studentId, 'STUDENT')
  }
}

const attemptService = new AttemptService()

// Background Expiration Worker: checks every 10s for expired attempts
if (process.env.NODE_ENV !== 'test') {
  const expirationInterval = setInterval(() => {
    attemptService.autoSubmitExpiredAttempts().catch(() => {})
  }, 10000)
  if (expirationInterval.unref) expirationInterval.unref()
}

module.exports = {
  attemptService,
  AttemptService,
  ATTEMPT_STATUS,
  TERMINAL_STATES,
  ALLOWED_TRANSITIONS
}
