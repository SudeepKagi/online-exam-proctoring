'use strict'

process.env.NODE_ENV = 'test'
process.env.CACHE_DRIVER = 'memory'
process.env.S3_MOCK = 'true'

const { describe, it, afterEach, mock } = require('node:test')
const assert = require('node:assert/strict')

const { attemptService } = require('../src/modules/attempts/attempts.service')
const attemptsController = require('../src/modules/attempts/attempts.controller')
const attemptsSql = require('../src/modules/attempts/attempts.sql')
const examsController = require('../src/modules/exams/exams.controller')
const { examService } = require('../src/modules/exams/exams.service')
const examsSql = require('../src/modules/exams/exams.sql')
const usersController = require('../src/modules/users/users.controller')
const { prisma } = require('../src/infra/postgres/client')

function createMockRes() {
  const headers = {}
  return {
    statusCode: 200,
    headers,
    body: null,
    set(k, v) { headers[k.toLowerCase()] = v; return this },
    setHeader(k, v) { headers[k.toLowerCase()] = v; return this },
    status(c) { this.statusCode = c; return this },
    json(p) { this.body = p; return this }
  }
}

describe('Phase 3 Result-Release Rule & Deadline Enforcement Suite', () => {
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
    mock.restoreAll()
    while (restored.length) restored.pop()()
  })

  it('1. Early submit strips score and exposes server resultsReleaseAt before window closes', async () => {
    const futureEnd = new Date(Date.now() + 10 * 60 * 1000)
    const exam = { id: 'exam-1', endTime: futureEnd, proctoringConfig: { resultsReleasePolicy: 'IMMEDIATE' } }
    const attempt = {
      id: 'att-1',
      examId: 'exam-1',
      studentId: 'stu-1',
      status: 'IN_PROGRESS',
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      exam
    }

    mock.method(attemptsSql, 'findAttemptById', async () => attempt)
    overrideProp(prisma, 'examAttempt', {
      updateMany: async () => ({ count: 1 })
    })
    mock.method(attemptsSql, 'submitAndGradeAttempt', async () => ({
      ...attempt,
      status: 'SUBMITTED',
      score: 10,
      submittedAt: new Date()
    }))

    const result = await attemptService.submitAttempt('att-1', 'stu-1')
    assert.equal(result.alreadySubmitted, false)
    assert.equal(result.resultsReleased, false)
    assert.equal(result.resultsReleaseAt, futureEnd.toISOString())
    assert.equal(result.attempt.score, undefined, 'Score MUST NOT be present in student submit payload before endTime')
  })

  it('2. Concurrent double-click submit returns idempotently without exposing score before release', async () => {
    const futureEnd = new Date(Date.now() + 10 * 60 * 1000)
    const exam = { id: 'exam-1', endTime: futureEnd, proctoringConfig: {} }
    const submittedAttempt = {
      id: 'att-2',
      examId: 'exam-1',
      studentId: 'stu-1',
      status: 'SUBMITTED',
      score: 8,
      submittedAt: new Date(),
      exam
    }

    mock.method(attemptsSql, 'findAttemptById', async () => submittedAttempt)
    const result = await attemptService.submitAttempt('att-2', 'stu-1')
    assert.equal(result.alreadySubmitted, true)
    assert.equal(result.resultsReleased, false)
    assert.equal(result.attempt.score, undefined)
  })

  it('3. Results endpoint returns HTTP 423 RESULTS_LOCKED + releaseAt + Cache-Control: no-store before endTime', async () => {
    const futureEnd = new Date(Date.now() + 300000)
    const attUuid = '11111111-1111-4111-8111-111111111111'
    overrideProp(prisma, 'examAttempt', {
      findUnique: async () => ({
        id: attUuid,
        examId: 'exam-1',
        studentId: 'stu-1',
        status: 'SUBMITTED',
        score: 9,
        startedAt: new Date(Date.now() - 60000),
        submittedAt: new Date(),
        student: { id: 'stu-1', fullName: 'Demo Student', institutionId: 'STU01' },
        answers: [{ questionId: 'q1', selectedOptionIndex: 1 }],
        exam: {
          id: 'exam-1',
          title: 'Midterm OS',
          courseCode: 'CS301',
          durationMinutes: 60,
          startTime: new Date(Date.now() - 120000),
          endTime: futureEnd,
          passingMarks: 4,
          proctoringConfig: { resultsReleasePolicy: 'IMMEDIATE' },
          questions: [{ id: 'q1', questionText: 'Q1?', options: ['A', 'B', 'C', 'D'], correctOptionIndex: 1, marks: 10 }]
        }
      })
    })

    const res = createMockRes()
    await attemptsController.getAttemptResults(
      { params: { attemptId: attUuid }, user: { id: 'stu-1', role: 'STUDENT' } },
      res,
      (err) => { throw err }
    )

    assert.equal(res.statusCode, 423)
    assert.equal(res.body.code, 'RESULTS_LOCKED')
    assert.equal(res.body.releaseAt, futureEnd.toISOString())
    assert.equal(res.body.resultsReleased, false)
    assert.equal(res.body.attempt.score, undefined)
    assert.equal(res.body.questions, undefined)
    assert.match(res.headers['cache-control'], /no-store/)
  })

  it('4. Results endpoint automatically unlocks HTTP 200 with scores & review once serverTime >= exam.endTime (and for Faculty before endTime)', async () => {
    const pastEnd = new Date(Date.now() - 60000)
    const futureEnd = new Date(Date.now() + 600000)
    const attUuid = '22222222-2222-4222-8222-222222222222'

    let currentEndTime = pastEnd
    overrideProp(prisma, 'examAttempt', {
      findUnique: async () => ({
        id: attUuid,
        examId: 'exam-1',
        studentId: 'stu-1',
        status: 'SUBMITTED',
        score: 10,
        startedAt: new Date(Date.now() - 120000),
        submittedAt: new Date(Date.now() - 70000),
        student: { id: 'stu-1', fullName: 'Demo Student', institutionId: 'STU01' },
        answers: [{ questionId: 'q1', selectedOptionIndex: 1 }],
        exam: {
          id: 'exam-1',
          createdById: 'fac-1',
          title: 'Midterm OS',
          courseCode: 'CS301',
          durationMinutes: 60,
          startTime: new Date(Date.now() - 3600000),
          endTime: currentEndTime,
          passingMarks: 4,
          proctoringConfig: {},
          questions: [{ id: 'q1', questionText: 'Q1?', options: ['A', 'B', 'C', 'D'], correctOptionIndex: 1, marks: 10 }]
        }
      })
    })

    // Case A: Student after window end -> unlocked 200
    const stuRes = createMockRes()
    await attemptsController.getAttemptResults(
      { params: { attemptId: attUuid }, user: { id: 'stu-1', role: 'STUDENT' } },
      stuRes,
      (err) => { throw err }
    )
    assert.equal(stuRes.statusCode, 200)
    assert.equal(stuRes.body.resultsReleased, true)
    assert.equal(stuRes.body.attempt.score, 10)
    assert.equal(stuRes.body.questions[0].correctOptionIndex, 1)

    // Case B: Faculty BEFORE window end -> allowed to review per institutional policy
    currentEndTime = futureEnd
    const facRes = createMockRes()
    await attemptsController.getAttemptResults(
      { params: { attemptId: attUuid }, user: { id: 'fac-1', role: 'FACULTY' } },
      facRes,
      (err) => { throw err }
    )
    assert.equal(facRes.statusCode, 200)
    assert.equal(facRes.body.attempt.score, 10)
  })

  it('5. Student exam list & GDPR export strip scores before window end, and getExamById hides correct answers', async () => {
    const futureEnd = new Date(Date.now() + 600000)
    overrideProp(prisma, 'user', {
      findUnique: async () => ({ id: 'stu-1', role: 'STUDENT', profileMetadata: { department: 'CS', semester: 'Sem 6' } })
    })
    overrideProp(prisma, 'examAssignment', {
      findMany: async () => ([])
    })
    overrideProp(prisma, 'exam', {
      findMany: async () => ([{
        id: 'exam-1',
        title: 'OS Quiz',
        courseCode: 'CS301',
        status: 'PUBLISHED',
        startTime: new Date(Date.now() - 60000),
        endTime: futureEnd,
        durationMinutes: 30,
        proctoringConfig: {},
        createdById: 'fac-1'
      }])
    })
    overrideProp(prisma, 'examAttempt', {
      findMany: async () => ([{
        id: 'att-1',
        examId: 'exam-1',
        studentId: 'stu-1',
        status: 'SUBMITTED',
        score: 7,
        exam: { id: 'exam-1', title: 'OS Quiz', courseCode: 'CS301', endTime: futureEnd },
        answers: [],
        proctoringLogs: []
      }])
    })
    overrideProp(prisma, 'studentReadinessReport', { findMany: async () => [] })
    overrideProp(prisma, 'studentConsent', { findMany: async () => [] })

    const listRes = createMockRes()
    await examsController.getStudentExams({ user: { id: 'stu-1', role: 'STUDENT' } }, listRes, (e) => { throw e })
    assert.equal(listRes.body.exams[0].resultsReleased, false)
    assert.equal(listRes.body.exams[0].score, null, 'Student exam list must nullify score before endTime')

    const exportRes = createMockRes()
    await usersController.exportUserData({ params: { userId: 'stu-1' }, user: { id: 'stu-1', role: 'STUDENT' } }, exportRes, (e) => { throw e })
    assert.equal(exportRes.body.attempts[0].score, null, 'GDPR export must nullify score before endTime')

    mock.method(examsSql, 'findExamById', async () => ({
      id: 'exam-1',
      status: 'EVALUATED', // Even if flagged EVALUATED early, endTime is future!
      endTime: futureEnd,
      proctoringConfig: {}
    }))
    let capturedIncludeCorrect = null
    mock.method(examsSql, 'getQuestionsByExamId', async (_id, includeCorrect) => {
      capturedIncludeCorrect = includeCorrect
      return []
    })
    await examService.getExamById('exam-1', { id: 'stu-1', role: 'STUDENT' })
    assert.equal(capturedIncludeCorrect, false, 'Student getExamById must never leak correct answers before endTime')
  })

  it('6. Saving answer after attempt expires transitions to TIMED_OUT and rejects with 409 ATTEMPT_EXPIRED', async () => {
    const expiredAt = new Date(Date.now() - 5000)
    mock.method(attemptsSql, 'findAttemptById', async () => ({
      id: 'att-exp',
      examId: 'exam-1',
      studentId: 'stu-1',
      status: 'IN_PROGRESS',
      expiresAt: expiredAt
    }))
    let gradedAs = null
    overrideProp(prisma, 'examAttempt', {
      updateMany: async () => ({ count: 1 })
    })
    mock.method(attemptsSql, 'submitAndGradeAttempt', async (_id, opts) => {
      gradedAs = opts?.targetStatus
      return { id: 'att-exp', status: opts?.targetStatus, score: 4 }
    })

    await assert.rejects(
      () => attemptService.saveAnswer('att-exp', 'stu-1', 'q1', 2),
      (err) => err.status === 409 && err.code === 'ATTEMPT_EXPIRED'
    )
    assert.equal(gradedAs, 'TIMED_OUT')
  })

  it('7. Scoring engine computes exact partial, negative, and unattempted marks cleanly', async () => {
    let savedScore = null
    overrideProp(prisma, 'examAttempt', {
      findUnique: async () => ({
        id: 'att-score',
        answers: [
          { questionId: 'q1', selectedOptionIndex: 1 }, // Correct: +2
          { questionId: 'q2', selectedOptionIndex: 0 }, // Wrong: -0.5
          { questionId: 'q4', selectedOptionIndex: 105 } // Multi-select bits 0 & 2 -> partial 2 * 1 = +2
        ],
        exam: {
          questions: [
            { id: 'q1', options: ['A', 'B', 'C', 'D'], correctOptionIndex: 1, marks: 2, negativeMarks: 0.5 },
            { id: 'q2', options: ['A', 'B', 'C', 'D'], correctOptionIndex: 2, marks: 2, negativeMarks: 0.5 },
            { id: 'q3', options: ['A', 'B', 'C', 'D'], correctOptionIndex: 0, marks: 3, negativeMarks: 1 }, // Unattempted: 0
            { id: 'q4', options: { type: 'MULTI_SELECT', options: ['A', 'B', 'C', 'D'], correctIndices: [0, 1, 2], partialMark: 1 }, correctOptionIndex: 0, marks: 3, negativeMarks: 1 }
          ]
        }
      }),
      update: async ({ data }) => {
        savedScore = data.score
        return { id: 'att-score', status: data.status, score: data.score }
      }
    })

    // Call real SQL grading function by restoring original submitAndGradeAttempt
    const realSql = require('../src/modules/attempts/attempts.sql')
    const graded = await realSql.submitAndGradeAttempt('att-score', { targetStatus: 'SUBMITTED' })
    assert.equal(graded.score, 3.5)
    assert.equal(savedScore, 3.5)
  })
})
