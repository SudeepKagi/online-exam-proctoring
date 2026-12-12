'use strict'

process.env.NODE_ENV = 'test'
process.env.CACHE_DRIVER = 'memory'
process.env.S3_MOCK = 'true'

const { describe, it, afterEach, mock } = require('node:test')
const assert = require('node:assert/strict')
const axios = require('axios')

const { generateExamQuestions } = require('../src/modules/exams/ai.generator')
const examsOpsController = require('../src/modules/exams/exams.ops.controller')
const { prisma } = require('../src/infra/postgres/client')

function createMockRes() {
  const res = {
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    body: null,
    _listeners: {},
    status(code) { this.statusCode = code; return this },
    json(payload) { this.body = payload; this.headersSent = true; this.writableEnded = true; return this },
    on(evt, fn) { this._listeners[evt] = fn; return this },
    off(evt) { delete this._listeners[evt]; return this }
  }
  return res
}

describe('Phase 2 AI Generator Robustness & Controller Integration Suite', () => {
  const originalEnv = { ...process.env }

  afterEach(() => {
    process.env = { ...originalEnv }
    mock.restoreAll()
  })

  it('1. Topic-only mode with empty syllabusText succeeds with mock Gemini JSON output', async () => {
    process.env.GEMINI_API_KEY = 'fake-gemini-key'
    mock.method(axios, 'post', async () => ({
      data: {
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                title: 'Process Scheduling',
                questions: [
                  {
                    questionText: 'Which scheduling algorithm chooses the process with minimum burst time?',
                    options: ['FCFS', 'Shortest Job First', 'Round Robin', 'Multilevel Queue'],
                    correctOptionIndex: 1,
                    difficulty: 'MEDIUM',
                    explanation: 'SJF minimizes average waiting time by picking shortest CPU burst.'
                  },
                  {
                    questionText: 'What prevents starvation in priority scheduling?',
                    options: ['Preemption', 'Aging', 'Thrashing', 'Spooling'],
                    correctOptionIndex: 1,
                    difficulty: 'EASY',
                    explanation: 'Aging gradually increases waiting processes priority.'
                  }
                ]
              })
            }]
          }
        }]
      }
    }))

    const result = await generateExamQuestions({
      topic: 'Operating Systems Process Scheduling',
      syllabusText: '',
      difficulty: 'MEDIUM',
      count: 2
    })

    assert.equal(result.source, 'gemini')
    assert.equal(result.mode, 'topic-only')
    assert.equal(result.questions.length, 2)
    assert.equal(result.questions[0].groundingStatus, 'TOPIC_ONLY')
    assert.equal(result.questions[0].options.length, 4)
  })

  it('2. Repairs malformed JSON response on retry and keeps partial valid questions', async () => {
    process.env.GEMINI_API_KEY = 'fake-gemini-key'
    let callCount = 0
    mock.method(axios, 'post', async () => {
      callCount++
      if (callCount === 1) {
        return { data: { candidates: [{ content: { parts: [{ text: 'not valid json {{{' }] } }] } }
      }
      return {
        data: {
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  questions: [
                    {
                      questionText: 'What is a semaphore used for in concurrent systems?',
                      options: ['Synchronization', 'Disk formatting', 'BIOS boot', 'Cache flushing'],
                      correctOptionIndex: 0
                    },
                    {
                      questionText: 'Invalid duplicate option item',
                      options: ['Same', 'Same', 'Other', 'Another'],
                      correctOptionIndex: 0
                    }
                  ]
                })
              }]
            }
          }]
        }
      }
    })

    const result = await generateExamQuestions({
      topic: 'Concurrency',
      syllabusText: '',
      count: 2
    })

    assert.ok(callCount >= 2)
    assert.equal(result.questions.length, 1)
    assert.equal(result.partialSuccess, true)
    assert.ok(result.rejectedCount >= 1)
  })

  it('3. Maps provider 429 rate-limit cleanly without leaking secrets or raw stack', async () => {
    process.env.GEMINI_API_KEY = 'super-secret-gemini-key-123'
    delete process.env.OPENAI_API_KEY
    mock.method(axios, 'post', async () => {
      const err = new Error('Request failed for key super-secret-gemini-key-123')
      err.response = { status: 429, data: { error: { message: 'Quota exceeded' } } }
      throw err
    })

    await assert.rejects(
      () => generateExamQuestions({ topic: 'Databases', syllabusText: '', count: 3 }),
      (err) => {
        assert.equal(err.status, 429)
        assert.equal(err.code, 'AI_RATE_LIMITED')
        assert.equal(err.message.includes('super-secret'), false)
        return true
      }
    )
  })

  it('4. Maps provider timeout cleanly to 504 AI_TIMEOUT', async () => {
    process.env.GEMINI_API_KEY = 'fake-gemini-key'
    delete process.env.OPENAI_API_KEY
    mock.method(axios, 'post', async () => {
      const err = new Error('timeout of 35000ms exceeded')
      err.code = 'ECONNABORTED'
      throw err
    })

    await assert.rejects(
      () => generateExamQuestions({ topic: 'Networking', syllabusText: '', count: 3 }),
      (err) => {
        assert.equal(err.status, 504)
        assert.equal(err.code, 'AI_TIMEOUT')
        return true
      }
    )
  })

  it('5. Fails over from Gemini 500 to OpenAI when both keys are configured', async () => {
    process.env.GEMINI_API_KEY = 'fake-gemini-key'
    process.env.OPENAI_API_KEY = 'fake-openai-key'
    mock.method(axios, 'post', async (url) => {
      if (String(url).includes('generativelanguage')) {
        const err = new Error('Internal Server Error')
        err.response = { status: 500 }
        throw err
      }
      return {
        data: {
          choices: [{
            message: {
              content: JSON.stringify({
                questions: [
                  {
                    questionText: 'Which HTTP status indicates Too Many Requests?',
                    options: ['400', '403', '429', '503'],
                    correctOptionIndex: 2
                  }
                ]
              })
            }
          }]
        }
      }
    })

    const result = await generateExamQuestions({ topic: 'HTTP Protocols', syllabusText: '', count: 1 })
    assert.equal(result.source, 'openai')
    assert.equal(result.questions.length, 1)
  })

  it('6. Deduplicates against existing exam questions when dedupeAgainstExisting is enabled', async () => {
    process.env.GEMINI_API_KEY = 'fake-gemini-key'
    mock.method(axios, 'post', async () => ({
      data: {
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                questions: [
                  {
                    questionText: 'What is the primary purpose of virtual memory paging in operating systems?',
                    options: ['Address translation', 'CPU cooling', 'Audio rendering', 'Network routing'],
                    correctOptionIndex: 0
                  },
                  {
                    questionText: 'What does a Translation Lookaside Buffer cache?',
                    options: ['Recent virtual-to-physical page translations', 'Disk sectors', 'TCP sockets', 'BIOS tables'],
                    correctOptionIndex: 0
                  }
                ]
              })
            }]
          }
        }]
      }
    }))

    const result = await generateExamQuestions({
      topic: 'Virtual Memory',
      syllabusText: '',
      count: 2,
      dedupeAgainstExisting: true,
      existingQuestions: [{ questionText: 'What is the primary purpose of virtual memory in operating systems?' }]
    })

    assert.equal(result.questions.length, 1)
    assert.ok(result.questions[0].questionText.includes('Translation Lookaside Buffer'))
    assert.equal(result.rejectionReasons.DUPLICATE_QUESTION, 1)
  })

  it('7. Controller rejects invalid count > 50 and caches Idempotency-Key responses', async () => {
    const badRes = createMockRes()
    await examsOpsController.generateQuestions({
      params: { id: '11111111-1111-4111-8111-111111111111' },
      body: { topic: 'OS', count: 55 },
      headers: {},
      user: { id: '22222222-2222-4222-8222-222222222222', role: 'FACULTY' }
    }, badRes, () => {})

    assert.equal(badRes.statusCode, 400)
    assert.equal(badRes.body.code, 'VALIDATION_ERROR')

    const originalExamProp = Object.getOwnPropertyDescriptor(prisma, 'exam')
    Object.defineProperty(prisma, 'exam', {
      configurable: true,
      value: {
        findUnique: async () => ({
          id: '11111111-1111-4111-8111-111111111111',
          createdById: '22222222-2222-4222-8222-222222222222',
          questions: []
        })
      }
    })
    delete process.env.GEMINI_API_KEY
    delete process.env.OPENAI_API_KEY

    try {
      const idemKey = `idem-${Date.now()}`
      const req1 = {
        params: { id: '11111111-1111-4111-8111-111111111111' },
        body: { topic: 'TCP Congestion Control', count: 2, difficulty: 'MEDIUM', language: 'English' },
        headers: { 'idempotency-key': idemKey },
        user: { id: '22222222-2222-4222-8222-222222222222', role: 'FACULTY' }
      }
      const res1 = createMockRes()
      await examsOpsController.generateQuestions(req1, res1, (err) => { throw err })
      assert.equal(res1.statusCode, 200)
      assert.equal(res1.body.count, 2)

      const res2 = createMockRes()
      await examsOpsController.generateQuestions(req1, res2, (err) => { throw err })
      assert.equal(res2.statusCode, 200)
      assert.equal(res2.body.deduplicated, true)
    } finally {
      if (originalExamProp) Object.defineProperty(prisma, 'exam', originalExamProp)
      else delete prisma.exam
    }
  })

  it('8. Retries transient ECONNABORTED timeout and tops up partial short-fall to exact requested count (10/10)', async () => {
    process.env.GEMINI_API_KEY = 'fake-gemini-key'
    let callCount = 0
    const topics = [
      'First-Come First-Served convoy effect in batch pipelines',
      'Shortest Remaining Time First preemption overhead comparison',
      'Round Robin time quantum sizing impact on context switching',
      'Multilevel Feedback Queue aging threshold preventing starvation',
      'Completely Fair Scheduler red-black tree virtual runtime tracking',
      'Priority inversion mitigated by priority inheritance protocols',
      'Real-time Earliest Deadline First schedulability utilization bound',
      'Symmetric multiprocessing processor affinity cache warmth',
      'I/O-bound process voluntary blocking before quantum expiry',
      'Rate Monotonic Scheduling static priority period assignment'
    ]
    const mkMcq = (idx) => ({
      questionText: `Which statement accurately evaluates ${topics[idx]}?`,
      options: [`Correct analysis of ${topics[idx]}`, `Unrelated fault A${idx}`, `Incorrect premise B${idx}`, `Invalid metric C${idx}`],
      correctOptionIndex: 0,
      difficulty: 'MEDIUM'
    })

    mock.method(axios, 'post', async () => {
      callCount++
      if (callCount === 1) {
        const err = new Error('timeout of 45000ms exceeded')
        err.code = 'ECONNABORTED'
        throw err
      }
      if (callCount === 2) {
        // Simulates model initially returning only 3 questions when 10 were asked
        return {
          data: {
            candidates: [{ content: { parts: [{ text: JSON.stringify({ questions: [mkMcq(0), mkMcq(1), mkMcq(2)] }) }] } }]
          }
        }
      }
      // Top-up round supplies the missing 7 questions
      return {
        data: {
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  questions: [mkMcq(3), mkMcq(4), mkMcq(5), mkMcq(6), mkMcq(7), mkMcq(8), mkMcq(9)]
                })
              }]
            }
          }]
        }
      }
    })

    const result = await generateExamQuestions({
      topic: 'Operating Systems CPU Scheduling',
      syllabusText: '',
      count: 10
    })

    assert.ok(callCount >= 3, `Expected retry + top-up pass, got ${callCount} calls`)
    assert.equal(result.questions.length, 10)
    assert.equal(result.aiAudit.modelName, 'gemini-3.5-flash-lite')
  })

  it('9. Multi-chunk document-grounded generation does not cap 10-question requests at 3', async () => {
    process.env.GEMINI_API_KEY = 'fake-gemini-key'
    const pages = Array.from({ length: 4 }, (_, i) => ({
      pageNumber: i + 1,
      wordCount: 400,
      isReadable: true,
      text: `Page ${i + 1} explains virtual memory paging hardware TLB misses page tables segmentation and swap partition eviction policies in detail. `.repeat(15)
    }))
    const fullText = pages.map((p) => p.text).join('\n\n')
    const subtopics = [
      'TLB shootdown invalidation',
      'Two-level page table radix indexing',
      'Copy-on-write fork page sharing',
      'Clock second-chance eviction',
      'Working set thrashing prevention',
      'Huge page internal fragmentation',
      'Inverted page table hashing',
      'Belady anomaly in FIFO',
      'Segmentation fault protection bounds',
      'Demand paging page-fault handler'
    ]
    let qCounter = 0

    mock.method(axios, 'post', async (_url, body) => {
      const prompt = body?.contents?.[0]?.parts?.[0]?.text || ''
      const m = prompt.match(/Target count for this slice:\s*(\d+)/i)
      const sliceTarget = m ? parseInt(m[1], 10) : 5
      const batch = []
      for (let i = 0; i < sliceTarget; i++) {
        const label = subtopics[qCounter % subtopics.length]
        const n = ++qCounter
        batch.push({
          questionText: `In ${label} (item ${n}), what mechanism resolves TLB and page table lookups?`,
          options: [`Hardware MMU walk ${n}`, `BIOS interrupt ${n}`, `DMA ring flush ${n}`, `Spinlock yield ${n}`],
          correctOptionIndex: 0,
          sourcePage: 1,
          supportingExcerpt: 'explains virtual memory paging hardware TLB misses page tables segmentation'
        })
      }
      return {
        data: { candidates: [{ content: { parts: [{ text: JSON.stringify({ questions: batch }) }] } }] }
      }
    })

    const result = await generateExamQuestions({
      topic: 'Virtual Memory',
      syllabusText: fullText,
      pages,
      count: 10
    })

    assert.equal(result.questions.length, 10)
  })

  it('10. toExamDto strips invigilatorCredentials and sebConfigKey from student exam payloads', () => {
    const { toExamDto } = require('../src/modules/exams/exams.service')
    const rawExam = {
      id: 'ex-1',
      createdById: 'fac-1',
      proctoringConfig: {
        sebRequired: true,
        sebConfigKey: 'secret-seb-key-9999',
        invigilatorCredentials: {
          loginId: 'INV-AAAA-111',
          password: 'PlaintextPassword!'
        }
      }
    }

    const studentDto = toExamDto(rawExam, { id: 'stu-1', role: 'STUDENT' })
    assert.equal(studentDto.proctoringConfig.invigilatorCredentials, undefined)
    assert.equal(studentDto.proctoringConfig.sebConfigKey, undefined)
    assert.equal(studentDto.proctoringConfig.sebRequired, true)

    const ownerDto = toExamDto(rawExam, { id: 'fac-1', role: 'FACULTY' })
    assert.equal(ownerDto.proctoringConfig.invigilatorCredentials.loginId, 'INV-AAAA-111')
    assert.equal(ownerDto.proctoringConfig.sebConfigKey, '••••••••9999')
  })
})
