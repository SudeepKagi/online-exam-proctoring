#!/usr/bin/env node
'use strict'

/**
 * Idempotent Demo Seed Script (`scripts/ops/seed-demo.js`)
 *
 * Safely upserts clearly isolated demo accounts (`demo.*@proctornet.local`) and
 * `[DEMO]` exams without touching or wiping any existing institutional/production data.
 *
 * Usage:
 *   DEMO_PASSWORD="<chosen-demo-password>" node --env-file=/opt/proctornet/shared/.env scripts/ops/seed-demo.js
 */

const bcrypt = require('bcryptjs')
const path = require('path')
const { PrismaClient } = require(path.resolve(__dirname, '../../node_modules/@prisma/client'))

const prisma = new PrismaClient()

const DEMO_PREFIX = '[DEMO]'
const LIVE_QUIZ_TITLE = `${DEMO_PREFIX} Live Verification Quiz`
const AI_SANDBOX_TITLE = `${DEMO_PREFIX} AI Synthesis Sandbox`

async function main() {
  const demoPassword = String(process.env.DEMO_PASSWORD || '').trim()
  if (demoPassword.length < 10) {
    console.error('ERROR: Set DEMO_PASSWORD env var (min 10 chars) before running seed-demo.js.')
    process.exit(1)
  }

  const passwordHash = await bcrypt.hash(demoPassword, 10)
  const now = new Date()
  const windowMinutes = Math.max(5, Math.min(30, parseInt(process.env.DEMO_WINDOW_MINUTES || '10', 10)))

  const demoUsers = [
    {
      email: 'demo.admin@proctornet.local',
      fullName: 'Demo Administrator',
      role: 'ADMIN',
      institutionId: 'DEMO-ADM-01',
      profileMetadata: { department: 'Administration', designation: 'System Administrator' }
    },
    {
      email: 'demo.faculty@proctornet.local',
      fullName: 'Demo Faculty',
      role: 'FACULTY',
      institutionId: 'DEMO-FAC-01',
      profileMetadata: { department: 'Computer Science and Engineering', designation: 'Associate Professor' }
    },
    {
      email: 'demo.invigilator@proctornet.local',
      fullName: 'Demo Invigilator',
      role: 'INVIGILATOR',
      institutionId: 'DEMO-INV-01',
      profileMetadata: { department: 'Computer Science and Engineering', designation: 'Senior Proctor' }
    },
    {
      email: 'demo.student@proctornet.local',
      fullName: 'Demo Student',
      role: 'STUDENT',
      institutionId: 'DEMO-STU-01',
      profileMetadata: { department: 'Computer Science and Engineering', semester: 'Sem 6' }
    }
  ]

  const userMap = {}
  for (const u of demoUsers) {
    const saved = await prisma.user.upsert({
      where: { email: u.email },
      update: {
        fullName: u.fullName,
        role: u.role,
        institutionId: u.institutionId,
        passwordHash,
        status: 'APPROVED',
        mustChangePassword: false,
        profileComplete: true,
        profileMetadata: u.profileMetadata
      },
      create: {
        email: u.email,
        fullName: u.fullName,
        role: u.role,
        institutionId: u.institutionId,
        passwordHash,
        status: 'APPROVED',
        mustChangePassword: false,
        profileComplete: true,
        profileMetadata: u.profileMetadata
      }
    })
    userMap[u.role] = saved
  }

  // Clean up ONLY previous ephemeral [DEMO] probe/sandbox exams authored by demo.faculty
  const oldDemos = await prisma.exam.findMany({
    where: {
      createdById: userMap.FACULTY.id,
      title: { startsWith: DEMO_PREFIX }
    },
    select: { id: true, title: true }
  })

  for (const ex of oldDemos) {
    await prisma.proctoringLog.deleteMany({ where: { attempt: { examId: ex.id } } })
    await prisma.attemptAnswer.deleteMany({ where: { attempt: { examId: ex.id } } })
    await prisma.examAttempt.deleteMany({ where: { examId: ex.id } })
    await prisma.examAssignment.deleteMany({ where: { examId: ex.id } })
    await prisma.question.deleteMany({ where: { examId: ex.id } })
    await prisma.exam.delete({ where: { id: ex.id } })
  }

  // 1. Short-window Published Demo Exam (open immediately for `windowMinutes`, results locked until endTime)
  const liveStart = new Date(now.getTime() - 30 * 1000)
  const liveEnd = new Date(now.getTime() + windowMinutes * 60 * 1000)

  const liveExam = await prisma.exam.create({
    data: {
      title: LIVE_QUIZ_TITLE,
      courseCode: 'DEMO101',
      description: 'Live presentation verification quiz demonstrating Result-Release Lock and live proctoring.',
      createdById: userMap.FACULTY.id,
      startTime: liveStart,
      endTime: liveEnd,
      durationMinutes: windowMinutes,
      status: 'PUBLISHED',
      proctoringConfig: {
        department: 'Computer Science and Engineering',
        semester: 'Sem 6',
        cameraRequired: true,
        fullScreenMode: true,
        sebRequired: false,
        resultsReleasePolicy: 'AFTER_WINDOW'
      },
      questions: {
        create: [
          {
            questionText: 'Which scheduling algorithm chooses the waiting process with the smallest CPU burst next?',
            options: ['First-Come, First-Served (FCFS)', 'Shortest Job First (SJF)', 'Round Robin', 'Multilevel Feedback Queue'],
            correctOptionIndex: 1,
            marks: 2,
            negativeMarks: 0,
            displayOrder: 0
          },
          {
            questionText: 'How does aging prevent starvation in priority-based CPU scheduling?',
            options: [
              'By resetting process burst timers every millisecond',
              'By gradually increasing priority of processes that wait for a long time',
              'By disabling hardware interrupts cleanly',
              'By switching to LIFO queue semantics'
            ],
            correctOptionIndex: 1,
            marks: 2,
            negativeMarks: 0.5,
            displayOrder: 1
          },
          {
            questionText: 'Which HTTP status code enforces pre-release exam result locking until window end?',
            options: ['200 OK', '401 Unauthorized', '423 Locked', '503 Service Unavailable'],
            correctOptionIndex: 2,
            marks: 2,
            negativeMarks: 0,
            displayOrder: 2
          }
        ]
      }
    }
  })

  await prisma.examAssignment.createMany({
    data: [
      { examId: liveExam.id, userId: userMap.STUDENT.id, assignedRole: 'STUDENT' },
      { examId: liveExam.id, userId: userMap.INVIGILATOR.id, assignedRole: 'INVIGILATOR' }
    ]
  })

  // 2. Draft Sandbox Exam for demonstrating AI MCQ Synthesis -> Review -> Publish
  const draftStart = new Date(now.getTime() + 10 * 60 * 1000)
  const draftEnd = new Date(draftStart.getTime() + 15 * 60 * 1000)

  const draftExam = await prisma.exam.create({
    data: {
      title: AI_SANDBOX_TITLE,
      courseCode: 'DEMO102',
      description: 'Draft workspace for live AI question generation and authoring walkthrough.',
      createdById: userMap.FACULTY.id,
      startTime: draftStart,
      endTime: draftEnd,
      durationMinutes: 10,
      status: 'DRAFT',
      proctoringConfig: {
        department: 'Computer Science and Engineering',
        semester: 'Sem 6',
        cameraRequired: false,
        fullScreenMode: false,
        sebRequired: false,
        resultsReleasePolicy: 'AFTER_WINDOW'
      }
    }
  })

  console.log(JSON.stringify({
    seeded: true,
    accounts: demoUsers.map(u => ({ role: u.role, email: u.email })),
    liveExam: { id: liveExam.id, title: liveExam.title, startTime: liveStart, endTime: liveEnd, windowMinutes },
    draftExam: { id: draftExam.id, title: draftExam.title, startTime: draftStart, endTime: draftEnd }
  }, null, 2))
}

main()
  .catch((err) => {
    console.error('Demo seed failed:', err)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
