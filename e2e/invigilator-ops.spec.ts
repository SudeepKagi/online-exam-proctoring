import { test, expect } from '@playwright/test'
import { createActor } from './helpers/actors'
import { api } from './helpers/api'
import { resetCleanRoom, setExamScheduleDates, SEEDED_FACULTY, SEEDED_INVIGILATOR, SEEDED_STUDENTS } from './helpers/cleanroom'

test.describe('E2E: Invigilator Operations Flow', () => {
  test.describe.configure({ mode: 'serial' })

  let examId = ''

  test.beforeAll(async () => {
    await resetCleanRoom()
  })

  test('Violation increments badge -> open sheet -> suspend attempt locks student screen -> resume unlocks', async ({ browser }) => {
    test.setTimeout(120000)

    // 1. Setup Active Published Exam
    const faculty = await createActor(browser, 'faculty')
    try {
      await faculty.page.goto('/login')
      await faculty.page.locator('input[type="text"]').fill(SEEDED_FACULTY.email)
      await faculty.page.locator('input[type="password"]').fill(SEEDED_FACULTY.password)
      await faculty.page.locator('button[type="submit"]').click()
      await faculty.page.waitForURL(url => url.pathname.includes('/faculty'), { timeout: 15000 })

      const now = new Date()
      const examRes = await api.for(faculty).postRaw('/api/v1/exams', {
        title: 'Realtime Integrity Monitored Exam',
        subject: 'INV-701',
        courseCode: 'INV-701',
        startTime: new Date(now.getTime() + 10 * 60 * 1000).toISOString(),
        endTime: new Date(now.getTime() + 190 * 60 * 1000).toISOString(),
        durationMinutes: 60
      })
      expect(examRes.status).toBe(201)
      examId = examRes.body?.exam?.id

      await api.for(faculty).postRaw(`/api/v1/exams/${examId}/questions`, {
        questionText: 'What is the maximum allowed latency for proctoring violation alerts?',
        options: ['Less than 2 seconds (soft realtime)', '10 minutes', '1 hour', 'None'],
        correctOptionIndex: 0,
        marks: 50
      })

      const pubRes = await api.for(faculty).postRaw(`/api/v1/exams/${examId}/publish`, {})
      expect([200, 204]).toContain(pubRes.status)
      await setExamScheduleDates(examId, { startTime: new Date(now.getTime() - 5 * 60 * 1000) })
    } finally {
      await faculty.close()
    }

    // 2. Invigilator Logs in and Opens Live Console
    const invigilator = await createActor(browser, 'invigilator')
    const student = await createActor(browser, 'student')

    try {
      await invigilator.page.goto('/login')
      await invigilator.page.locator('input[type="text"]').fill(SEEDED_INVIGILATOR.email)
      await invigilator.page.locator('input[type="password"]').fill(SEEDED_INVIGILATOR.password)
      await invigilator.page.locator('button[type="submit"]').click()
      await invigilator.page.waitForURL(url => url.pathname.includes('/invigilator'), { timeout: 15000 })
      await invigilator.page.goto('/invigilator/console')
      await expect(invigilator.page.getByText('Live Proctoring Console')).toBeVisible({ timeout: 10000 })

      // 3. Student Logs in and Enters Arena
      await student.page.goto('/login')
      await student.page.locator('input[type="text"]').fill(SEEDED_STUDENTS[0].email)
      await student.page.locator('input[type="password"]').fill(SEEDED_STUDENTS[0].password)
      await student.page.locator('button[type="submit"]').click()
      await student.page.waitForURL(url => url.pathname.includes('/student'), { timeout: 15000 })

      // Direct entry to Arena
      await student.page.goto(`/student/exams/${examId}/arena`)
      await expect(student.page.getByText('Question 1 of 1')).toBeVisible({ timeout: 15000 })

      // 4. Trigger Multiple Distinct Violations from Student (without reloading invigilator console!)
      await student.page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', writable: true })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await student.page.keyboard.press('F12')
      await student.page.keyboard.press('Control+c')

      // 5. Invigilator sees student card AND live Violation Stream auto-render in real time (NO reload!)
      const studentCard = invigilator.page.locator('[data-testid="candidate-card"], [data-slot="card"]').filter({ hasText: /Alice Johnson|Candidate/i }).first()
      await expect(studentCard).toBeVisible({ timeout: 15000 })
      await expect(studentCard).toContainText(/Violations/i, { timeout: 10000 })
      await expect(invigilator.page.getByTestId('violation-stream')).toContainText(/Tab Switch|Developer Tools|Clipboard Copy/i, { timeout: 15000 })
      await expect(invigilator.page.getByTestId('violation-stream')).toContainText(/F12|switched browser tabs|copy/i, { timeout: 15000 })

      // Click Audit History button on card to open Sheet
      await studentCard.getByRole('button', { name: /Audit History/i }).click()
      await expect(invigilator.page.getByText(/Telemetry & Security Audit Sheet/i)).toBeVisible({ timeout: 10000 })

      // 6. Click Suspend Attempt button
      const suspendBtn = invigilator.page.getByRole('button', { name: /Suspend Attempt/i })
      await expect(suspendBtn).toBeVisible()
      await suspendBtn.click()

      // 7. Verify Student Screen Immediately Locks
      await expect(student.page.getByTestId('suspended-overlay')).toBeVisible({ timeout: 10000 })

      // 8. Invigilator Resumes Attempt
      const resumeBtn = invigilator.page.getByRole('button', { name: /Resume Attempt/i })
      await expect(resumeBtn).toBeVisible({ timeout: 10000 })
      await resumeBtn.click()

      // 9. Verify Student Screen Unlocks
      await expect(student.page.getByTestId('suspended-overlay')).not.toBeVisible({ timeout: 10000 })

    } finally {
      await student.close()
      await invigilator.close()
    }
  })

  test('Legacy violation types (e.g. SCREEN_SHARE_ENDED) render with label "Screen share ended (legacy)" in audit sheet', async ({ browser }) => {
    test.setTimeout(60000)

    const invigilator = await createActor(browser, 'invigilator')
    try {
      await invigilator.page.goto('/login')
      await invigilator.page.locator('input[type="text"]').fill(SEEDED_INVIGILATOR.email)
      await invigilator.page.locator('input[type="password"]').fill(SEEDED_INVIGILATOR.password)
      await invigilator.page.locator('button[type="submit"]').click()
      await invigilator.page.waitForURL(url => url.pathname.includes('/invigilator'), { timeout: 15000 })
      await invigilator.page.goto('/invigilator/console')
      await expect(invigilator.page.getByText('Live Proctoring Console')).toBeVisible({ timeout: 10000 })

      // Intercept attempt logs to include legacy SCREEN_SHARE_ENDED violation
      await invigilator.page.route('**/api/v1/proctoring/attempts/*/logs', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'success',
            logs: [
              {
                id: 'legacy-log-1',
                eventType: 'SCREEN_SHARE_ENDED',
                severity: 'CRITICAL',
                createdAt: new Date().toISOString()
              }
            ]
          })
        })
      })

      // Click student card Audit History to open Sheet
      const studentCard = invigilator.page.locator('[data-testid="candidate-card"], [data-slot="card"]').filter({ hasText: /Alice Johnson|Candidate/i }).first()
      await expect(studentCard).toBeVisible({ timeout: 10000 })
      await studentCard.getByRole('button', { name: /Audit History/i }).click()
      await expect(invigilator.page.getByText(/Telemetry & Security Audit Sheet/i)).toBeVisible({ timeout: 10000 })

      // Verify legacy violation renders friendly label "Screen share ended (legacy)"
      await expect(invigilator.page.getByText('Screen share ended (legacy)')).toBeVisible({ timeout: 10000 })
    } finally {
      await invigilator.close()
    }
  })

  test('Identity verification queue: filter by Identity Queue -> review photo -> approve candidate identity', async ({ browser }) => {
    test.setTimeout(60000)

    const invigilator = await createActor(browser, 'invigilator')
    try {
      await invigilator.page.goto('/login')
      await invigilator.page.locator('input[type="text"]').fill(SEEDED_INVIGILATOR.email)
      await invigilator.page.locator('input[type="password"]').fill(SEEDED_INVIGILATOR.password)
      await invigilator.page.locator('button[type="submit"]').click()
      await invigilator.page.waitForURL(url => url.pathname.includes('/invigilator'), { timeout: 15000 })
      await invigilator.page.goto('/invigilator/console')
      await expect(invigilator.page.getByText('Live Proctoring Console')).toBeVisible({ timeout: 10000 })

      // Mock live feed candidates with one pending identity review
      const fakeAttemptId = 'a0000000-0000-4000-8000-000000000001'
      const fakeStudentId = 'b0000000-0000-4000-8000-000000000002'

      await invigilator.page.route('**/api/v1/proctoring/exams/*/live', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'success',
            candidates: [
              {
                studentId: fakeStudentId,
                attemptId: fakeAttemptId,
                studentName: 'Bob ReviewCandidate',
                institutionId: 'USN-099',
                attemptStatus: 'IN_PROGRESS',
                violationCount: 0,
                faceStatus: 'PENDING_APPROVAL',
                faceVerified: false,
                latestSnapshotUrl: null,
                lastActiveAt: new Date().toISOString()
              }
            ],
            violations: []
          })
        })
      })

      // Route mock attempt logs to return empty clean logs
      await invigilator.page.route('**/api/v1/proctoring/attempts/*/logs', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'success', logs: [] })
        })
      })

      // Reload to ingest route mock
      await invigilator.page.reload()

      // 1. Verify "Identity Queue (1)" button is present
      const idQueueBtn = invigilator.page.locator('button').filter({ hasText: /Identity Queue/i })
      await expect(idQueueBtn).toBeVisible({ timeout: 10000 })
      await idQueueBtn.click()

      // 2. Candidate card is visible with "ID Review" badge
      const candidateCard = invigilator.page.locator('[data-testid="candidate-card"], [data-slot="card"]').filter({ hasText: /Bob ReviewCandidate/i }).first()
      await expect(candidateCard).toBeVisible({ timeout: 10000 })
      await expect(candidateCard.getByText('ID Review')).toBeVisible()

      // 3. Open Audit Sheet
      await candidateCard.getByRole('button', { name: /Audit History/i }).click()
      await expect(invigilator.page.getByText(/Telemetry & Security Audit Sheet/i)).toBeVisible({ timeout: 10000 })

      // 4. Verify Identity Verification Section with Approve Identity button
      const approveBtn = invigilator.page.getByRole('button', { name: /Approve Identity/i })
      await expect(approveBtn).toBeVisible({ timeout: 10000 })

      // 5. Mock Approve Identity Endpoint
      await invigilator.page.route('**/api/v1/attempts/*/approve-identity', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'success', faceStatus: 'APPROVED', faceVerified: true })
        })
      })

      // Click Approve Identity
      await approveBtn.click()

      // 6. Verify badge switches to Approved
      await expect(invigilator.page.getByText('Approved')).toBeVisible({ timeout: 10000 })
    } finally {
      await invigilator.close()
    }
  })
})
