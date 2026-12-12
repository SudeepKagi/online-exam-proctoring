'use strict'

const proctoringSql = require('./proctoring.sql')
const { socketEmitter } = require('../../infra/websocket/emitter')
const { logger } = require('../../shared/logging')
const { prisma } = require('../../infra/postgres/client')
const { ROLES, normalizeRole } = require('../../shared/roles')
const {
  normalizeViolationType,
  CANONICAL_SEVERITY,
  getViolationDescription
} = require('../../shared/violationTypes')

const HEARTBEAT_EVENT_TYPES = new Set(['HEARTBEAT_SNAPSHOT', 'SCREEN_SAMPLE'])

class ProctoringService {
  constructor(maxBatch = 100, flushIntervalMs = 50) {
    this.buffer = []
    this.maxBatch = maxBatch
    this.flushIntervalMs = flushIntervalMs
    this.timer = null
    this.io = null
  }

  setIO(io) { this.io = io }

  async recordViolation({ attemptId, examId, eventType, severity = null, metadata = {}, evidenceS3Key = null }) {
    if (!attemptId || !eventType) {
      const err = new Error('attemptId and eventType are required')
      err.status = 400
      throw err
    }

    const rawType = String(eventType).trim()
    const isHeartbeat = HEARTBEAT_EVENT_TYPES.has(rawType)
    const canonicalType = isHeartbeat ? rawType : (normalizeViolationType(rawType) || rawType)
    const resolvedSeverity = String(severity || CANONICAL_SEVERITY[canonicalType] || 'MEDIUM').toUpperCase()

    const snapshotDataUrl = metadata?.snapshotDataUrl || null
    const cleanMeta = (metadata && typeof metadata === 'object') ? { ...metadata } : {}
    if (!isHeartbeat && !cleanMeta.reason && !cleanMeta.detail && !cleanMeta.description) {
      cleanMeta.reason = getViolationDescription(canonicalType, cleanMeta)
    }
    if (snapshotDataUrl) cleanMeta.snapshotDataUrl = snapshotDataUrl

    return new Promise((resolve, reject) => {
      this.buffer.push({
        attemptId,
        examId,
        eventType: canonicalType,
        severity: resolvedSeverity,
        metadata: cleanMeta,
        evidenceS3Key: evidenceS3Key || (snapshotDataUrl ? 'inline-base64' : null),
        resolve,
        reject
      })

      if (this.buffer.length >= this.maxBatch) this.flush()
      else if (!this.timer) this.timer = setTimeout(() => this.flush(), this.flushIntervalMs)
    })
  }

  emitLiveInsertedEvent(insertedRecord, queuedItem) {
    try {
      const att = insertedRecord?.updatedAttempt
      const targetExamId = queuedItem?.examId || att?.examId
      if (!targetExamId) return

      const eventType = insertedRecord?.eventType || queuedItem.eventType
      const severity = insertedRecord?.severity || queuedItem.severity || 'MEDIUM'
      const metadata = (insertedRecord?.metadata && typeof insertedRecord.metadata === 'object')
        ? { ...insertedRecord.metadata }
        : { ...(queuedItem?.metadata || {}) }
      const snapshotDataUrl = metadata.snapshotDataUrl || queuedItem?.metadata?.snapshotDataUrl || null
      if (snapshotDataUrl) delete metadata.snapshotDataUrl

      const studentId = att?.studentId || insertedRecord?.studentId || metadata.studentId || null
      const studentName = att?.student?.fullName || insertedRecord?.studentName || metadata.studentName || 'Student'
      const institutionId = att?.student?.institutionId || insertedRecord?.institutionId || metadata.institutionId || '—'
      const violationCount = att?.violationCount ?? 0
      const status = att?.status || 'IN_PROGRESS'
      const createdAt = insertedRecord?.createdAt || new Date().toISOString()
      const description = getViolationDescription(eventType, metadata)
      const isHeartbeat = HEARTBEAT_EVENT_TYPES.has(eventType)

      if (!isHeartbeat) {
        socketEmitter.emitToInvigilators(targetExamId, 'proctoring:violation', {
          id: insertedRecord?.id ? String(insertedRecord.id) : `live-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          attemptId: queuedItem.attemptId,
          examId: targetExamId,
          studentId,
          studentName,
          institutionId,
          eventType,
          severity,
          metadata,
          reason: metadata.reason || description,
          description,
          snapshotDataUrl,
          evidenceKey: insertedRecord?.evidenceKey || queuedItem?.evidenceS3Key || null,
          violationCount,
          attemptStatus: status,
          createdAt
        })
      }

      socketEmitter.emitToInvigilators(targetExamId, 'attempt:updated', {
        examId: targetExamId,
        attemptId: queuedItem.attemptId,
        studentId,
        studentName,
        institutionId,
        attemptStatus: status,
        violationCount,
        ...(isHeartbeat ? {} : { latestViolationType: eventType, latestViolationReason: description }),
        ...(snapshotDataUrl ? { latestSnapshotUrl: snapshotDataUrl } : {}),
        faceStatus: att?.faceStatus,
        faceVerified: att?.faceVerified,
        invigilatorApproved: att?.invigilatorApproved,
        lastActiveAt: createdAt
      })
    } catch (_) {}
  }

  async broadcastLiveEvent({ attemptId, examId, eventType, severity, snapshotDataUrl, metadata }) {
    // Kept for backward compatibility if called directly by external tests/hooks
    try {
      const att = await prisma.examAttempt.findUnique({
        where: { id: attemptId },
        include: { student: true }
      })
      const targetExamId = examId || att?.examId
      if (!targetExamId) return

      const studentId = att?.studentId || metadata?.studentId || null
      const studentName = att?.student?.fullName || metadata?.studentName || 'Student'
      const institutionId = att?.student?.institutionId || metadata?.institutionId || '—'
      const violationCount = att?.violationCount || 0
      const status = att?.status || 'IN_PROGRESS'
      const cleanMeta = (metadata && typeof metadata === 'object') ? { ...metadata } : {}
      if (snapshotDataUrl) delete cleanMeta.snapshotDataUrl
      const description = getViolationDescription(eventType, cleanMeta)
      const isHeartbeat = HEARTBEAT_EVENT_TYPES.has(eventType)

      if (!isHeartbeat) {
        socketEmitter.emitToInvigilators(targetExamId, 'proctoring:violation', {
          id: `live-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          attemptId, examId: targetExamId, studentId, studentName, institutionId, eventType, severity,
          metadata: cleanMeta, reason: cleanMeta.reason || description, description,
          snapshotDataUrl, violationCount, attemptStatus: status, createdAt: new Date().toISOString()
        })
      }

      socketEmitter.emitToInvigilators(targetExamId, 'attempt:updated', {
        examId: targetExamId, attemptId, studentId, studentName, institutionId, attemptStatus: status,
        violationCount, ...(isHeartbeat ? {} : { latestViolationType: eventType, latestViolationReason: description }),
        ...(snapshotDataUrl ? { latestSnapshotUrl: snapshotDataUrl } : {}), lastActiveAt: new Date().toISOString()
      })
    } catch (_) {}
  }

  async attachEvidenceToLog(logId, user, { evidenceKey = null, snapshotDataUrl = null } = {}) {
    const parsedId = /^\d+$/.test(String(logId)) ? BigInt(String(logId)) : null
    if (!parsedId) {
      const err = new Error('Valid logId is required')
      err.status = 400
      throw err
    }

    const log = await prisma.proctoringLog.findUnique({
      where: { id: parsedId },
      include: { attempt: { include: { student: true } } }
    })
    if (!log) {
      const err = new Error('Violation log not found')
      err.status = 404
      throw err
    }

    const role = normalizeRole(user?.role)
    if (role === ROLES.STUDENT && log.attempt?.studentId !== user?.id) {
      const err = new Error('Forbidden')
      err.status = 403
      throw err
    }

    const existingMeta = (log.metadata && typeof log.metadata === 'object') ? { ...log.metadata } : {}
    if (snapshotDataUrl) existingMeta.snapshotDataUrl = snapshotDataUrl

    const updated = await prisma.proctoringLog.update({
      where: { id: parsedId },
      data: {
        evidenceKey: evidenceKey || log.evidenceKey,
        metadata: existingMeta
      }
    })

    const examId = log.attempt?.examId
    if (examId) {
      socketEmitter.emitToInvigilators(examId, 'proctoring:violation_updated', {
        id: String(updated.id),
        attemptId: updated.attemptId,
        studentId: log.attempt?.studentId || null,
        evidenceKey: updated.evidenceKey,
        snapshotDataUrl: snapshotDataUrl || existingMeta.snapshotDataUrl || null
      })
      if (snapshotDataUrl || existingMeta.snapshotDataUrl) {
        socketEmitter.emitToInvigilators(examId, 'attempt:updated', {
          examId,
          attemptId: updated.attemptId,
          studentId: log.attempt?.studentId || null,
          latestSnapshotUrl: snapshotDataUrl || existingMeta.snapshotDataUrl,
          lastActiveAt: new Date().toISOString()
        })
      }
    }

    return {
      id: String(updated.id),
      evidenceKey: updated.evidenceKey,
      snapshotDataUrl: existingMeta.snapshotDataUrl || null
    }
  }

  async flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    if (this.buffer.length === 0) return

    const batch = this.buffer.splice(0, this.maxBatch)
    const logsToInsert = batch.map(b => ({
      attemptId: b.attemptId, eventType: b.eventType, severity: b.severity,
      metadata: b.metadata, evidenceS3Key: b.evidenceS3Key
    }))

    try {
      const inserted = await proctoringSql.batchInsertLogs(logsToInsert)
      batch.forEach((b, idx) => {
        const record = inserted[idx] || { status: 'recorded' }
        this.emitLiveInsertedEvent(record, b)
        b.resolve(record)
      })
    } catch (err) {
      logger.error({ error: err.message }, 'Failed to flush proctoring batch to database')
      batch.forEach(b => b.reject(err))
    }

    if (this.buffer.length > 0) this.timer = setTimeout(() => this.flush(), this.flushIntervalMs)
  }

  async flushBuffer() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    while (this.buffer.length > 0) await this.flush()
  }

  async shutdownProctoringBuffer() { return this.flushBuffer() }
  async getAttemptLogs(attemptId) { return proctoringSql.getLogsByAttempt(attemptId) }
  async getExamLogs(examId) { return proctoringSql.getLogsByExam(examId) }

  async getLiveExamFeed(examId) {
    const exam = await prisma.exam.findUnique({
      where: { id: examId },
      select: { id: true, title: true, courseCode: true, status: true, startTime: true, endTime: true }
    })
    if (!exam) {
      const err = new Error('Exam not found')
      err.status = 404
      throw err
    }

    const [assignments, attempts, rawViolations] = await Promise.all([
      prisma.examAssignment.findMany({ where: { examId, assignedRole: 'STUDENT' }, include: { user: true } }),
      prisma.examAttempt.findMany({ where: { examId }, include: { student: true } }),
      prisma.proctoringLog.findMany({
        where: { attempt: { examId }, eventType: { notIn: ['HEARTBEAT_SNAPSHOT', 'SCREEN_SAMPLE'] } },
        include: { attempt: { include: { student: true } } },
        orderBy: { createdAt: 'desc' },
        take: 50
      })
    ])

    const candidateMap = new Map()
    for (const a of assignments) {
      if (a.user) candidateMap.set(a.user.id, { studentId: a.user.id, studentName: a.user.fullName || a.user.email, institutionId: a.user.institutionId || '—' })
    }
    for (const att of attempts) {
      if (att.student && !candidateMap.has(att.studentId)) {
        candidateMap.set(att.studentId, { studentId: att.studentId, studentName: att.student.fullName || att.student.email, institutionId: att.student.institutionId || '—' })
      }
    }

    const attemptMap = new Map(attempts.map(a => [a.studentId, a]))
    const attemptIds = attempts.map(a => a.id)
    const latestLogs = attemptIds.length ? await prisma.proctoringLog.findMany({
      where: { attemptId: { in: attemptIds } },
      orderBy: { createdAt: 'desc' },
      take: 150
    }) : []

    const snapMap = new Map()
    const latestViolationMap = new Map()
    for (const l of latestLogs) {
      if (!snapMap.has(l.attemptId) && l.metadata?.snapshotDataUrl) {
        snapMap.set(l.attemptId, { url: l.metadata.snapshotDataUrl, at: l.createdAt })
      }
      if (!latestViolationMap.has(l.attemptId) && !HEARTBEAT_EVENT_TYPES.has(l.eventType)) {
        latestViolationMap.set(l.attemptId, {
          eventType: l.eventType,
          reason: getViolationDescription(l.eventType, l.metadata),
          at: l.createdAt
        })
      }
    }

    const candidates = Array.from(candidateMap.values()).map(c => {
      const att = attemptMap.get(c.studentId)
      const snap = att ? snapMap.get(att.id) : null
      const latestV = att ? latestViolationMap.get(att.id) : null
      return {
        ...c,
        attemptId: att?.id || null,
        attemptStatus: att?.status || 'NOT_STARTED',
        violationCount: att?.violationCount || 0,
        faceStatus: att?.faceStatus || null,
        faceVerified: Boolean(att?.faceVerified),
        invigilatorApproved: Boolean(att?.invigilatorApproved),
        similarityBucket: att?.similarityBucket || null,
        facePhotoKey: att?.facePhotoKey || null,
        latestViolationType: latestV?.eventType || null,
        latestViolationReason: latestV?.reason || null,
        latestSnapshotUrl: snap?.url || null,
        lastActiveAt: latestV?.at || snap?.at || att?.startedAt || null
      }
    })

    const violations = rawViolations.map(v => {
      const meta = (v.metadata && typeof v.metadata === 'object') ? { ...v.metadata } : {}
      const snapUrl = meta.snapshotDataUrl || null
      if (snapUrl) delete meta.snapshotDataUrl
      const description = getViolationDescription(v.eventType, meta)
      return {
        id: String(v.id),
        attemptId: v.attemptId,
        studentId: v.attempt?.studentId || null,
        studentName: v.attempt?.student?.fullName || 'Student',
        institutionId: v.attempt?.student?.institutionId || '—',
        eventType: v.eventType,
        severity: v.severity,
        metadata: meta,
        reason: meta.reason || description,
        description,
        evidenceKey: v.evidenceKey || null,
        snapshotDataUrl: snapUrl,
        createdAt: v.createdAt
      }
    })

    return { status: 'success', exam, candidates, violations }
  }
}

const proctoringService = new ProctoringService()
const flushBuffer = () => proctoringService.flushBuffer()
const shutdownProctoringBuffer = () => proctoringService.shutdownProctoringBuffer()

module.exports = {
  proctoringService,
  ProctoringService,
  flushBuffer,
  shutdownProctoringBuffer
}
