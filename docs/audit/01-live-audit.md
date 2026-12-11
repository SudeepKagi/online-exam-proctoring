# Phase 1 — Live Site Audit (`https://proctornet.duckdns.org`)

- **Audited Release:** `release-e4813d946520864be4d471c39f587f3ccea9ec0a` (`main` @ `c5722a9`)
- **Audit Branch:** `fix/demo-ready`
- **Browsers & Viewports:** Headless Playwright Chromium (`1440x900` desktop, `390x844` mobile) with fake WebRTC camera/mic permissions (`--use-fake-ui-for-media-stream`, `--use-fake-device-for-media-stream`).
- **Demo Accounts Used:** `demo.admin@proctornet.local`, `demo.faculty@proctornet.local`, `demo.invigilator@proctornet.local`, `demo.student@proctornet.local`.
- **Pre-Audit Live Snapshot:** `s3://proctornet-storage-prod-858109978489/backups/postgres/proctornet_backup_20261211_090908.sql.gz` (592 KB).

---

## Route & Layout Verification Summary

- Checked **25 routes** across Public, Admin, Faculty, Invigilator, and Student portals (`desktop` and `mobile`), plus unauthenticated deep-link redirects, forbidden cross-role access, browser back/forward, and reloads.
- **0 uncaught `pageerror`** exceptions, **0 horizontal overflows (`scrollWidth <= innerWidth`)**, **0 broken `<img>` tags**, **0 failed network requests (`requestfailed`)**.
- Strict light canvas `#fbfcfd` (`rgb(251, 252, 253)`) verified on all routes.

---

## Findings & Defects (Prioritized)

| ID | Severity | Role / Route | Issue Summary | Expected vs Actual | Evidence |
| --- | --- | --- | --- | --- | --- |
| **AUD-01** | **P0** | Faculty `/faculty/exams/:id` (`POST /api/v1/exams/:id/generate-questions`) | AI MCQ generator returns **0 questions (`HTTP 200`, `count: 0`)** when using Topic-only mode | Modal labels *Syllabus Excerpt* as `(Optional)`. Submitting Topic `"Operating Systems Process Scheduling"` alone calls Gemini, then `verifyAndFilterGroundedQuestions` drops 100% of generated MCQs (`EXCERPT_NOT_IN_SOURCE`). Frontend stays stuck with no feedback or preview. With notes pasted, only 3 of 5 requested questions returned (`count: 3`). | `live_audit_result.json` (`aiModalTopicOnly.response`, `aiModalWithNotes`), screenshot `11-faculty-ai-modal-topic-only.png` |
| **AUD-02** | **P0** | Student `/student/exams/:id/arena` & `/student/results/:attemptId` | **Result-Release Rule violated** — scores and correct answers leak immediately on submit before exam window closes | Submitting `[DEMO] Phase 1 E2E Lifecycle Probe` (`endTime` 2 minutes ahead) shows `"View Examination Results"` immediately on the post-submit screen, and opening `/student/results/:attemptId` immediately exposes `FINAL SCORE: 2 / 4 pts (Passed)` and all `Correct Answer` indicators while the exam window is open. | `live_e2e_probe.json`, screenshots `25-student-post-submit.png`, `26-student-results-before-window-end.png` |
| **AUD-03** | **P0** | Faculty `/faculty/exams/:id` | **Repeated `404` console/network errors** on `/assignments` | Loading `/faculty/exams/:id` fires 4 requests to `GET /api/v1/exams/:id/assignments` returning `404 NOT_FOUND` (`Route GET /api/v1/exams/:id/assignments not found`). | `live_audit_result.json` lines 787–817 |
| **AUD-04** | **P0** | AI Server Timeout (`backend/src/app.js`) | `server.requestTimeout = 15000` is lower than AI call timeout (`25000`–`35000ms`) | Synchronous AI generation / PDF extraction exceeding 15s gets terminated at the Node HTTP server layer with connection reset / proxy `502`/`504`. | `backend/src/app.js#L139` |
| **AUD-05** | **P0** | Invigilator/Faculty WebSocket (`staffHandlers.js`) | `|| true` authorization bypass on `join_exam` room | Any authenticated Faculty or Invigilator can join any `examId` room regardless of assignment/ownership due to `|| true` fallback in `staffHandlers.js`. | `backend/src/infra/websocket/staffHandlers.js#L22-L25` |
| **AUD-06** | **P1** | Public & Login routes (`/`, `/login`, `/privacy`, etc.) | Unauthenticated `GET /api/v1/auth/me` logs **20+ `401` console errors** | Every unauthenticated route mount triggers `GET /api/v1/auth/me` -> `401 TOKEN_REQUIRED`, causing noisy browser console errors on landing & login pages. | `live_audit_result.json` lines 488–621 |
| **AUD-07** | **P1** | Student `/student/dashboard` | Duplicate `"Sem "` prefix in student metadata (`Semester: Sem Sem 6`) | Profile renders `"Semester: Sem Sem 6"` when `semester` already begins with `"Sem "`. | Screenshots `17-student-dashboard.png`, `19-student-mobile.png` |
| **AUD-08** | **P1** | All Modals (`frontend/src/components/ui/dialog.jsx`) | `DialogContent` lacks `role="dialog"`, `aria-modal="true"`, and `Escape` key handler | Pressing `Escape` on Exam Wizard (`09b-faculty-wizard-step1.png`) or AI Modal does not close the dialog (`wizardClosesOnEscape: false`). | `live_audit_result.json` line 362, `frontend/src/components/ui/dialog.jsx` |
| **AUD-09** | **P1** | Faculty Exam Wizard Step 2 (`ExamWizardStepAIReview.jsx`) | Silent fake fallback on failed AI regeneration / Add More Questions | Failures in `ExamWizardStepAIReview` silently reverse options or insert hardcoded boilerplate questions instead of surfacing an error + retry. | Code audit of `ExamWizardStepAIReview.jsx` |
| **AUD-10** | **P1** | Student Arena (`ExamArenaPage.jsx`) | Low-contrast `< Previous` button on Question 1 (`24-student-arena.png`) | Disabled/secondary `< Previous` button renders near-invisible pale gray text against a white card background, failing WCAG AA contrast. | Screenshot `24-student-arena.png` |
| **AUD-11** | **P1** | Faculty `/faculty/exams/:id` (`ExamManagePage.jsx`) | Multiple `#5266eb` primary CTA buttons & emoji chrome (`✨`) | Screen shows 3 solid `#5266eb` primary pills (`Publish Exam`, `AI Generate Questions`, `+ Add MCQ`) simultaneously, violating the Single Primary Action contract, plus `✨` emoji in button label and empty state. | Screenshot `10-faculty-exam-manage.png` |
| **AUD-12** | **P2** | Faculty Publish (`POST /api/v1/exams/:id/publish`) | Strict `startTime > now` check rejects recently-created drafts (`START_TIME_IN_PAST`) | Creating a draft and authoring MCQs for 1 minute pushes `startTime` into the past, triggering `400 START_TIME_IN_PAST` on Publish (`12-faculty-exam-publish-attempt.png`). | `live_audit_result.json` line 824, screenshot `12-faculty-exam-publish-attempt.png` |
| **AUD-13** | **P2** | Invigilator `/invigilator/console` (`23-invigilator-live-exam.png`) | Exam selector dropdown truncates long titles without tooltip & auto-picks newest draft | Select pill clips `[DEMO] Phase 1 E2E Lifecycle Probe (DEMO102...`; live student exam count stayed `0` until refresh/assignment sync. | Screenshot `23-invigilator-live-exam.png` |

---

## Resolution Tracking

All **P0** and **P1** findings (`AUD-01` through `AUD-11`, plus `AUD-12`–`AUD-13` UX improvements) will be fixed on branch `fix/demo-ready`, verified locally with Vitest + Playwright, deployed via PR -> `main` -> SSM, and **re-audited against `https://proctornet.duckdns.org` in Phase 8**.
