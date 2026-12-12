const { proctoringService } = require('./proctoring.service')

async function logViolation(req, res, next) {
  try {
    const rawEvents = Array.isArray(req.body) ? req.body : req.body?.events || [req.body]
    const results = []
    for (const evt of rawEvents) {
      if (!evt) continue
      let targetAttemptId = evt.attemptId || req.params.attemptId || req.body?.attemptId
      const targetExamId = evt.examId || req.body?.examId
      if (!targetAttemptId && req.user?.id && targetExamId) {
        const { prisma } = require('../../infra/postgres/client')
        const att = await prisma.examAttempt.findFirst({
          where: { studentId: req.user.id, examId: targetExamId },
          orderBy: { startedAt: 'desc' }
        })
        if (att) targetAttemptId = att.id
      }
      if (!targetAttemptId) continue

      const snapshotDataUrl = evt.snapshotDataUrl || req.body?.snapshotDataUrl || null
      const meta = (typeof evt.metadata === 'object' && evt.metadata !== null) ? { ...evt.metadata } : {}
      const reason = evt.reason || evt.detail || evt.description || meta.reason || meta.detail || null
      if (reason && !meta.reason) meta.reason = reason
      if (evt.source && !meta.source) meta.source = evt.source
      if (evt.shortcut && !meta.shortcut) meta.shortcut = evt.shortcut
      if (snapshotDataUrl) meta.snapshotDataUrl = snapshotDataUrl

      const result = await proctoringService.recordViolation({
        attemptId: targetAttemptId,
        examId: targetExamId,
        eventType: evt.eventType || evt.type || 'SCREEN_PROCTOR_EVENT',
        severity: evt.severity || null,
        metadata: meta,
        evidenceS3Key: evt.evidenceS3Key || evt.evidenceKey || null
      })
      results.push(result)
    }
    return res.status(200).json({ status: 'success', recorded: results.length, result: results[0] })
  } catch (err) {
    next(err)
  }
}

async function attachEvidence(req, res, next) {
  try {
    const { logId } = req.params
    const { evidenceKey, evidenceS3Key, snapshotDataUrl } = req.body || {}
    const updated = await proctoringService.attachEvidenceToLog(logId, req.user, {
      evidenceKey: evidenceKey || evidenceS3Key || null,
      snapshotDataUrl: snapshotDataUrl || null
    })
    return res.status(200).json({ status: 'success', log: updated })
  } catch (err) {
    next(err)
  }
}

async function getAttemptLogs(req, res, next) {
  try {
    const logs = await proctoringService.getAttemptLogs(req.params.attemptId)
    return res.status(200).json({ status: 'success', logs: logs || [] })
  } catch (err) {
    next(err)
  }
}

async function getExamLogs(req, res, next) {
  try {
    const logs = await proctoringService.getExamLogs(req.params.examId)
    return res.status(200).json({ status: 'success', logs: logs || [] })
  } catch (err) {
    next(err)
  }
}

async function getLiveExamFeed(req, res, next) {
  try {
    const result = await proctoringService.getLiveExamFeed(req.params.examId)
    return res.status(200).json(result)
  } catch (err) {
    next(err)
  }
}

module.exports = {
  logViolation,
  attachEvidence,
  getAttemptLogs,
  getExamLogs,
  getLiveExamFeed
}
