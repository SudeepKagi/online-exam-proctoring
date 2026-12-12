const { prisma } = require('../../infra/postgres/client')
const { getViolationDescription } = require('../../shared/violationTypes')

function mapLogRecord(log) {
  if (!log) return null
  const meta = (log.metadata && typeof log.metadata === 'object') ? log.metadata : {}
  return {
    id: String(log.id),
    attemptId: log.attemptId,
    eventType: log.eventType,
    severity: log.severity,
    metadata: meta,
    reason: meta.reason || meta.detail || getViolationDescription(log.eventType, meta),
    description: getViolationDescription(log.eventType, meta),
    evidenceS3Key: log.evidenceKey,
    evidenceKey: log.evidenceKey,
    snapshotDataUrl: meta.snapshotDataUrl || null,
    timestamp: log.createdAt,
    createdAt: log.createdAt,
    studentId: log.attempt?.studentId,
    studentName: log.attempt?.student?.fullName,
    studentEmail: log.attempt?.student?.email,
    institutionId: log.attempt?.student?.institutionId || '—'
  }
}

async function insertLog({ attemptId, eventType, severity = 'MEDIUM', metadata = null, evidenceS3Key = null, evidenceKey = null }) {
  const log = await prisma.proctoringLog.create({
    data: {
      attemptId,
      eventType,
      severity: String(severity).toUpperCase(),
      evidenceKey: evidenceKey || evidenceS3Key || null,
      metadata: metadata || {}
    }
  })
  let updated = null
  const isHeartbeat = eventType === 'HEARTBEAT_SNAPSHOT' || eventType === 'SCREEN_SAMPLE'
  if (attemptId && !isHeartbeat) {
    try {
      // Phase 2: Students are NEVER terminated by client counter threshold.
      // The violation count is recorded for live invigilator monitoring and faculty review.
      updated = await prisma.examAttempt.update({
        where: { id: attemptId },
        data: { violationCount: { increment: 1 } },
        include: { student: true, exam: true }
      })
    } catch (_) {}
  } else if (attemptId && isHeartbeat) {
    try {
      updated = await prisma.examAttempt.findUnique({
        where: { id: attemptId },
        include: { student: true, exam: true }
      })
    } catch (_) {}
  }
  return { ...mapLogRecord(log), updatedAttempt: updated }
}

async function batchInsertLogs(logs = []) {
  if (!logs || logs.length === 0) return []
  const inserted = []
  for (const log of logs) {
    const res = await insertLog(log)
    inserted.push(res)
  }
  return inserted
}

async function getLogsByAttempt(attemptId, limit = 100) {
  const logs = await prisma.proctoringLog.findMany({
    where: { attemptId },
    orderBy: { createdAt: 'desc' },
    take: Number(limit) || 100
  })
  return logs.map(mapLogRecord)
}

async function getLogsByExam(examId, limit = 200) {
  const logs = await prisma.proctoringLog.findMany({
    where: {
      attempt: { examId }
    },
    include: {
      attempt: {
        include: {
          student: true
        }
      }
    },
    orderBy: { createdAt: 'desc' },
    take: Number(limit) || 200
  })
  return logs.map(mapLogRecord)
}

module.exports = {
  insertLog,
  batchInsertLogs,
  getLogsByAttempt,
  getLogsByExam
}
