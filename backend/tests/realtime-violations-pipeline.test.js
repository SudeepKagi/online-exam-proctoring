'use strict'

/**
 * Real-time Socket.IO & Proctoring Pipeline Integration Tests
 *
 * Tests actual HTTP server + Socket.IO WebSocket + PostgreSQL round-trips:
 * 1. Invigilator joins inv:{examId} and receives student:started & attempt:updated when student starts.
 * 2. Student records distinct custom violations (REST & WebSocket 'violation' event) with metadata/reason.
 * 3. Invigilator receives real-time proctoring:violation & attempt:updated with DB log id,
 *    exact incremented violationCount (never overwritten back to 0), studentId, and custom reason/description.
 * 4. Evidence attachment updates the DB log and emits proctoring:violation_updated in real time.
 * 5. Periodic live face checks (mode: 'periodic') log NO_FACE/MULTIPLE_FACES violations cleanly.
 */

const { describe, it, before, after } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const crypto = require('node:crypto')
const express = require('express')
const { io: ioc } = require('socket.io-client')

const { prisma } = require('../src/infra/postgres/client')
const { redisClient } = require('../src/infra/redis/client')
const { signToken } = require('../src/utils/jwt')
const { createWebSocketServer } = require('../src/infra/websocket/socket.server')
const { socketEmitter } = require('../src/infra/websocket/emitter')
const { proctoringService } = require('../src/modules/proctoring/proctoring.service')
const { attemptService } = require('../src/modules/attempts/attempts.service')
const { mediaService } = require('../src/modules/media/media.service')
const v1Router = require('../src/modules/router')
const { errorHandler } = require('../src/middleware/errorHandler')

function waitForSocketEvent(socket, event, predicate = () => true, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, listener)
      reject(new Error(`Timed out waiting for socket event "${event}"`))
    }, timeoutMs)

    function listener(payload) {
      if (predicate(payload)) {
        clearTimeout(timer)
        socket.off(event, listener)
        resolve(payload)
      }
    }
    socket.on(event, listener)
  })
}

describe('Real-Time Invigilator Violations & Telemetry Pipeline', () => {
  let server
  let io
  let baseUrl
  let invSocket
  let studentSocket
  let facultyUser
  let invigilatorUser
  let studentUser
  let exam
  let invToken
  let studentToken
  let attemptId

  before(async () => {
    const suffix = crypto.randomBytes(4).toString('hex')
    facultyUser = await prisma.user.create({
      data: {
        email: `fac-rt-${suffix}@test.local`,
        fullName: 'RT Faculty',
        passwordHash: 'hash',
        role: 'FACULTY'
      }
    })
    invigilatorUser = await prisma.user.create({
      data: {
        email: `inv-rt-${suffix}@test.local`,
        fullName: 'RT Invigilator',
        passwordHash: 'hash',
        role: 'INVIGILATOR'
      }
    })
    studentUser = await prisma.user.create({
      data: {
        email: `stu-rt-${suffix}@test.local`,
        fullName: 'RT Candidate',
        institutionId: `USN-RT-${suffix}`,
        passwordHash: 'hash',
        role: 'STUDENT',
        profileMetadata: {
          facePhotoDataUrl: 'data:image/jpeg;base64,' + Buffer.from('reference-photo-sample').toString('base64')
        }
      }
    })

    const now = new Date()
    exam = await prisma.exam.create({
      data: {
        title: `Realtime Violation Stream Exam ${suffix}`,
        courseCode: `RT-${suffix}`,
        createdById: facultyUser.id,
        startTime: new Date(now.getTime() - 60000),
        endTime: new Date(now.getTime() + 3600000),
        durationMinutes: 60,
        status: 'PUBLISHED',
        proctoringConfig: { sebRequired: false, cameraRequired: false }
      }
    })

    await prisma.question.create({
      data: {
        examId: exam.id,
        questionText: 'Realtime test question?',
        options: ['A', 'B', 'C', 'D'],
        correctOptionIndex: 0,
        marks: 10
      }
    })

    await prisma.examAssignment.create({
      data: { examId: exam.id, userId: invigilatorUser.id, assignedRole: 'INVIGILATOR' }
    })

    invToken = signToken({ sub: invigilatorUser.id, id: invigilatorUser.id, role: 'INVIGILATOR' })
    studentToken = signToken({ sub: studentUser.id, id: studentUser.id, role: 'STUDENT' })

    const app = express()
    app.use(express.json())
    app.use('/api/v1', v1Router)
    app.use(errorHandler)

    server = http.createServer(app)
    io = createWebSocketServer(server)
    proctoringService.setIO(io)

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    baseUrl = `http://127.0.0.1:${addr.port}`

    invSocket = ioc(baseUrl, {
      transports: ['websocket'],
      auth: { token: invToken }
    })
    studentSocket = ioc(baseUrl, {
      transports: ['websocket'],
      auth: { token: studentToken }
    })

    await Promise.all([
      new Promise((resolve, reject) => {
        invSocket.on('connect', resolve)
        invSocket.on('connect_error', reject)
      }),
      new Promise((resolve, reject) => {
        studentSocket.on('connect', resolve)
        studentSocket.on('connect_error', reject)
      })
    ])

    await new Promise((resolve, reject) => {
      invSocket.emit('inv:join', { examId: exam.id }, (ack) => {
        if (ack?.success) resolve()
        else reject(new Error(ack?.error || 'inv:join failed'))
      })
    })
  })

  after(async () => {
    try {
      await proctoringService.shutdownProctoringBuffer()
      if (invSocket) invSocket.disconnect()
      if (studentSocket) studentSocket.disconnect()
      if (io) io.close()
      if (server) await new Promise((resolve) => server.close(resolve))
      if (attemptId) {
        await prisma.proctoringLog.deleteMany({ where: { attemptId } })
        await prisma.attemptAnswer.deleteMany({ where: { attemptId } })
        await prisma.examAttempt.deleteMany({ where: { id: attemptId } })
      }
      if (exam?.id) {
        await prisma.examAssignment.deleteMany({ where: { examId: exam.id } })
        await prisma.question.deleteMany({ where: { examId: exam.id } })
        await prisma.exam.deleteMany({ where: { id: exam.id } })
      }
      if (studentUser?.id) await prisma.user.deleteMany({ where: { id: studentUser.id } })
      if (invigilatorUser?.id) await prisma.user.deleteMany({ where: { id: invigilatorUser.id } })
      if (facultyUser?.id) await prisma.user.deleteMany({ where: { id: facultyUser.id } })
      await socketEmitter.close()
      if (redisClient) await redisClient.disconnect()
      await prisma.$disconnect()
    } catch (_) {}
  })

  it('1. Invigilator receives student:started & attempt:updated in real time when student starts attempt', async () => {
    const startedPromise = waitForSocketEvent(
      invSocket,
      'student:started',
      (p) => p?.studentId === studentUser.id && p?.attemptStatus === 'IN_PROGRESS'
    )

    const startRes = await attemptService.startAttempt(exam.id, studentUser.id)
    attemptId = startRes.attempt.id
    assert.ok(attemptId)

    const evt = await startedPromise
    assert.equal(evt.attemptId, attemptId)
    assert.equal(evt.studentName, 'RT Candidate')
    assert.equal(evt.attemptStatus, 'IN_PROGRESS')
  })

  it('2. REST custom violation streams live to Invigilator with DB id, exact count, and custom description', async () => {
    const violationPromise = waitForSocketEvent(
      invSocket,
      'proctoring:violation',
      (p) => p?.attemptId === attemptId && p?.eventType === 'DEVTOOLS_OPENED'
    )
    const attemptUpdatePromise = waitForSocketEvent(
      invSocket,
      'attempt:updated',
      (p) => p?.attemptId === attemptId && p?.latestViolationType === 'DEVTOOLS_OPENED'
    )

    const res = await fetch(`${baseUrl}/api/v1/proctoring/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${studentToken}`
      },
      body: JSON.stringify({
        attemptId,
        examId: exam.id,
        eventType: 'DEVTOOLS_OPEN',
        severity: 'CRITICAL',
        metadata: {
          reason: 'Developer tools shortcut (F12) blocked',
          shortcut: 'F12',
          source: 'browser_proctoring'
        }
      })
    })
    assert.equal(res.status, 200)
    const body = await res.json()
    const createdId = body.result?.id

    const liveViolation = await violationPromise
    const liveAttempt = await attemptUpdatePromise

    assert.equal(String(liveViolation.id), String(createdId))
    assert.equal(liveViolation.studentId, studentUser.id)
    assert.equal(liveViolation.eventType, 'DEVTOOLS_OPENED')
    assert.equal(liveViolation.severity, 'CRITICAL')
    assert.equal(liveViolation.violationCount, 1)
    assert.ok(liveViolation.description.includes('Developer tools shortcut (F12) blocked'))
    assert.equal(liveAttempt.violationCount, 1)
    assert.equal(liveAttempt.latestViolationType, 'DEVTOOLS_OPENED')

    // Verify screenshot/evidence attachment updates DB and emits proctoring:violation_updated
    const evUpdatedPromise = waitForSocketEvent(
      invSocket,
      'proctoring:violation_updated',
      (p) => String(p?.id) === String(createdId)
    )
    const patchRes = await fetch(`${baseUrl}/api/v1/proctoring/events/${createdId}/evidence`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${studentToken}`
      },
      body: JSON.stringify({
        evidenceKey: `evidence/screenshots/${exam.id}/${attemptId}/test.jpg`,
        snapshotDataUrl: 'data:image/jpeg;base64,/9j/test'
      })
    })
    assert.equal(patchRes.status, 200)
    const evUpdated = await evUpdatedPromise
    assert.equal(evUpdated.snapshotDataUrl, 'data:image/jpeg;base64,/9j/test')
  })

  it('3. Socket.IO "violation" event from student no longer crashes and streams CLIPBOARD_COPY live', async () => {
    const livePromise = waitForSocketEvent(
      invSocket,
      'proctoring:violation',
      (p) => p?.attemptId === attemptId && p?.eventType === 'CLIPBOARD_COPY'
    )

    const ack = await new Promise((resolve) => {
      studentSocket.emit(
        'violation',
        {
          attemptId,
          eventType: 'CLIPBOARD_COPY',
          metadata: {
            reason: 'Clipboard copy shortcut blocked',
            shortcut: 'Ctrl+C',
            severity: 'MEDIUM'
          }
        },
        resolve
      )
    })

    assert.equal(ack.success, true)
    const liveViolation = await livePromise
    assert.equal(liveViolation.violationCount, 2)
    assert.ok(liveViolation.reason.includes('Clipboard copy shortcut blocked'))
  })

  it('4. Periodic face check (mode: periodic) records NO_FACE violation and streams live without blocking', async () => {
    const faceViolationPromise = waitForSocketEvent(
      invSocket,
      'proctoring:violation',
      (p) => p?.attemptId === attemptId && p?.eventType === 'NO_FACE'
    )

    const checkRes = await mediaService.verifyLiveFaceAgainstReference({
      studentId: studentUser.id,
      examId: exam.id,
      attemptId,
      mode: 'periodic',
      imageBase64: 'data:image/jpeg;base64,' + Buffer.from('no-face-periodic-probe-check-payload-1234567890').toString('base64')
    })

    assert.equal(checkRes.status, 'NO_FACE')
    const liveViolation = await faceViolationPromise
    assert.equal(liveViolation.eventType, 'NO_FACE')
    assert.equal(liveViolation.violationCount, 3)

    // Verify /proctoring/exams/:examId/live includes latestViolationType & custom descriptions
    const feedRes = await fetch(`${baseUrl}/api/v1/proctoring/exams/${exam.id}/live`, {
      headers: { Authorization: `Bearer ${invToken}` }
    })
    assert.equal(feedRes.status, 200)
    const feed = await feedRes.json()
    const cand = feed.candidates.find((c) => c.studentId === studentUser.id)
    assert.ok(cand)
    assert.equal(cand.violationCount, 3)
    assert.equal(cand.latestViolationType, 'NO_FACE')
    assert.ok(feed.violations.some((v) => v.eventType === 'DEVTOOLS_OPENED' && v.description.includes('F12')))
    assert.ok(feed.violations.some((v) => v.eventType === 'CLIPBOARD_COPY' && v.description.includes('Ctrl+C')))
  })
})
