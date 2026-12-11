'use strict'

process.env.NODE_ENV = 'test'
process.env.CACHE_DRIVER = 'memory'
process.env.S3_MOCK = 'true'

const { describe, it, afterEach } = require('node:test')
const assert = require('node:assert/strict')

const { canAccessExamAsStaff, assertStaffExamAccess } = require('../src/shared/examAccess')
const { handleStaffJoin } = require('../src/infra/websocket/staffHandlers')
const { csvCell } = require('../src/shared/csv')
const examsController = require('../src/modules/exams/exams.controller')
const mediaController = require('../src/modules/media/media.controller')
const { parseQuestionsExcel } = require('../src/modules/exams/exams.excel')
const { parseExcelBuffer } = require('../src/modules/users/users.excel')
const usersRoutes = require('../src/modules/users/users.routes')
const { prisma } = require('../src/infra/postgres/client')

describe('Phase 4 Edge Cases & Security Hardening Suite', () => {
  const restored = []
  function overrideProp(obj, key, val) {
    const prev = Object.getOwnPropertyDescriptor(obj, key)
    restored.push(() => {
      if (prev) Object.defineProperty(obj, key, prev)
      else delete obj[key]
    })
    Object.defineProperty(obj, key, { configurable: true, writable: true, value: val })
  }

  afterEach(() => {
    while (restored.length) restored.pop()()
  })

  it('1. WebSocket staffHandlers blocks unauthorized Faculty/Invigilator (no || true bypass)', async () => {
    overrideProp(prisma, 'exam', { findFirst: async () => null })
    overrideProp(prisma, 'examAssignment', { findFirst: async () => null })

    const joinedRooms = []
    const fakeSocket = {
      user: { id: 'faculty-other', role: 'FACULTY' },
      authorizedExams: new Set(),
      join: (room) => joinedRooms.push(room)
    }

    let ackResult = null
    await handleStaffJoin(fakeSocket, { examId: 'exam-private-1' }, (res) => { ackResult = res })
    assert.equal(ackResult.success, false)
    assert.match(ackResult.error, /Unauthorized/i)
    assert.equal(joinedRooms.length, 0)

    const invSocket = {
      user: { id: 'inv-other', role: 'INVIGILATOR', examId: 'exam-different' },
      authorizedExams: new Set(),
      join: (room) => joinedRooms.push(room)
    }
    let invAck = null
    await handleStaffJoin(invSocket, { examId: 'exam-private-1' }, (res) => { invAck = res })
    assert.equal(invAck.success, false)
    assert.equal(joinedRooms.length, 0)
  })

  it('2. Staff access guard allows Exam owner, Admin, and assigned Invigilator; blocks unrelated staff with 403', async () => {
    overrideProp(prisma, 'exam', {
      findFirst: async ({ where }) => (where.createdById === 'fac-owner' ? { id: where.id } : null)
    })
    overrideProp(prisma, 'examAssignment', {
      findFirst: async ({ where }) => (where.userId === 'inv-assigned' ? { id: 'assign-1' } : null)
    })

    assert.equal(await canAccessExamAsStaff('exam-1', { id: 'admin-1', role: 'ADMIN' }), true)
    assert.equal(await canAccessExamAsStaff('exam-1', { id: 'fac-owner', role: 'FACULTY' }), true)
    assert.equal(await canAccessExamAsStaff('exam-1', { id: 'inv-assigned', role: 'INVIGILATOR' }), true)
    assert.equal(await canAccessExamAsStaff('exam-1', { id: 'fac-intruder', role: 'FACULTY' }), false)

    await assert.rejects(
      () => assertStaffExamAccess('exam-1', { id: 'fac-intruder', role: 'FACULTY' }),
      (err) => err.status === 403 && err.code === 'FORBIDDEN'
    )

    let nextErr = null
    await examsController.getExamAttempts(
      { params: { id: 'exam-1' }, user: { id: 'fac-intruder', role: 'FACULTY' } },
      {},
      (err) => { nextErr = err }
    )
    assert.equal(nextErr.status, 403)
  })

  it('3. CSV encoder neutralizes formula injection prefixes and escapes double quotes', () => {
    assert.equal(csvCell('=cmd|"/C calc"!A0'), `"'=cmd|""/C calc""!A0"`)
    assert.equal(csvCell('+1+1'), `"'+1+1"`)
    assert.equal(csvCell('@SUM(1,1)'), `"'@SUM(1,1)"`)
    assert.equal(csvCell('Alice "A" Smith'), '"Alice ""A"" Smith"')
  })

  it('4. Invalid or non-xlsx Excel buffers return clean 400 INVALID_EXCEL_FILE instead of 500', async () => {
    const corruptBuffer = Buffer.from('plain text not an excel archive', 'utf8')
    await assert.rejects(
      () => parseQuestionsExcel(corruptBuffer),
      (err) => err.status === 400 && err.code === 'INVALID_EXCEL_FILE'
    )
    await assert.rejects(
      () => parseExcelBuffer(corruptBuffer),
      (err) => err.status === 400 && err.code === 'INVALID_EXCEL_FILE'
    )
  })

  it('5. Users admin routes enforce requireRole(ADMIN) and media endpoints block cross-user IDOR', async () => {
    const adminDashLayer = usersRoutes.stack.find((l) => l.route?.path === '/admin/dashboard')
    assert.ok(adminDashLayer, 'Expected /admin/dashboard route')
    assert.ok(adminDashLayer.route.stack.length >= 3, 'Expected authenticateToken + requireRole(ADMIN) middleware on /admin/dashboard')

    const adminStudentsLayer = usersRoutes.stack.find((l) => l.route?.path === '/admin/students' && l.route.methods.get)
    assert.ok(adminStudentsLayer.route.stack.length >= 3, 'Expected requireRole(ADMIN) on /admin/students')

    overrideProp(prisma, 'examAttempt', {
      findUnique: async () => ({
        id: 'att-stu-1',
        studentId: 'stu-1',
        examId: 'ex-1',
        faceVerified: false,
        faceStatus: 'NOT_VERIFIED',
        invigilatorApproved: false
      }),
      findFirst: async () => null
    })

    let statusCode = 200
    let body = null
    const resMock = {
      status(c) { statusCode = c; return this },
      json(d) { body = d; return this },
      setHeader() {}
    }

    await mediaController.getAttemptIdentityStatus(
      { params: { attemptId: 'att-stu-1' }, user: { id: 'stu-2', role: 'STUDENT' } },
      resMock,
      () => {}
    )
    assert.equal(statusCode, 403)
    assert.equal(body.code, 'FORBIDDEN')

    statusCode = 200
    body = null
    await mediaController.getAttemptIdentityStatus(
      { params: { attemptId: 'att-stu-1' }, user: { id: 'stu-1', role: 'STUDENT' } },
      resMock,
      () => {}
    )
    assert.equal(statusCode, 200)
    assert.equal(body.decision, 'PENDING')
    assert.equal(body.verified, false)

    statusCode = 200
    body = null
    await mediaController.serveUserPhoto(
      { params: { userId: 'stu-1', type: 'face' }, user: { id: 'stu-2', role: 'STUDENT' } },
      resMock,
      () => {}
    )
    assert.equal(statusCode, 403)
  })
})
