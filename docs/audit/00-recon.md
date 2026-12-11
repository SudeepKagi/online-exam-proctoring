# Phase 0 — Repository & Live Deployment Recon

**Date:** 2026-12-11  
**Branch:** `fix/demo-ready` (branched from `main` at `c5722a9`)  
**Target Live URL:** `https://proctornet.duckdns.org`  
**Deployed Repository:** `https://github.com/SudeepKagi/online-exam-proctoring.git` (note: `SudeepKagi/proctornet-rearchitecture` is an older/separate repo; live infrastructure and CI/CD run from `online-exam-proctoring`).

---

## 1. Live Production Environment (Verified via AWS SSM on `i-0d242d962823f0a89`, `ap-south-1`)

- **Active Release:** `release-e4813d946520864be4d471c39f587f3ccea9ec0a` (`2026-11-23T10:28:50.479Z`, PR #77)
- **Process Topology:** Single-node Ubuntu EC2 running:
  - `proctornet.service` (Systemd): Node.js (`--max-old-space-size=384 src/app.js`), `PORT=5000`, `APP_PROFILE=lite`, `CACHE_DRIVER=memory`, `QUEUE_DRIVER=postgres`, `MEDIA_DRIVER=snapshot`, `FACE_DRIVER=rekognition`, `START_WORKERS=true`
  - `caddy.service` (Systemd): Caddy reverse proxy terminating TLS (Let's Encrypt, valid until 2027-03-06) on ports 80/443, serving SPA static assets from `/opt/proctornet/current/frontend/dist`, proxying `/api/*`, `/socket.io/*`, `/healthz`, `/health` to `127.0.0.1:5000`, and blocking `/metrics*` and `/readyz*` externally.
  - **No Docker, Redis, RabbitMQ, or Python/Flask service running on EC2** (PostgreSQL is hosted on Supabase `aws-1-ap-southeast-1.pooler.supabase.com:5432`; Redis is bypassed via `CACHE_DRIVER=memory` in lite profile; face verification uses AWS Rekognition; object storage uses AWS S3 bucket `proctornet-storage-prod-858109978489`).
- **Smoke Check (`node scripts/ops/smoke-live.js`):** All 7 read-only checks PASSED (`healthz`, TLS, HSTS, `/login` HTML, `/api/v1/seb/ping`, CSP header check, S3 startup probe).
- **Live DB Snapshot (Read-Only):**
  - 18 users: 1 `ADMIN` (`admin@proctornet.com`), 1 `FACULTY` (`rajesh@gmail.com`), 1 `STUDENT` (`sudeepkagi@gmail.com`), 15 `INVIGILATOR` accounts (`inv*@proctornet.local`).
  - 15 exams (all `PUBLISHED`, windows in Nov 2026), 15 `exam_attempts`.
  - No dedicated `demo.*` accounts or upcoming short-window demo exam yet.

---

## 2. Codebase Inventory & Architecture

- **Workspaces:** `frontend/` (React 19, Vite 8, Tailwind CSS v4, Radix UI, React Router v7, Socket.io Client, Axios) and `backend/` (Node.js >=22, Express 4, Prisma 5, Socket.io 4, Zod 4, `pdf-parse`, `exceljs`, `sharp`, AWS SDK v3 for S3 & Rekognition).
- **Database Schema (`backend/prisma/schema.prisma`, 7 migrations):** 11 models — `User`, `Exam`, `Question`, `ExamAssignment`, `ExamAttempt`, `AttemptAnswer`, `ProctoringLog`, `SystemSetting`, `StudentReadinessReport`, `StudentConsent`, `ExamDraft`.
- **CI/CD & Deploy:**
  - `.github/workflows/ci.yml`: `lint-typecheck-build`, `migration-drift`, `backend-tests` (54 test files), `e2e` (24 Playwright specs), `seb-smoke`, `security` (tracked `.env` guard, `npm audit`, Gitleaks).
  - `scripts/ops/deploy-prod.js`: Local lint/typecheck/build -> S3 release tarball upload -> AWS SSM cutover with pre-deploy `pg_dump` to S3, additive migration guard, `prisma migrate deploy`, `caddy validate`, atomic `/opt/proctornet/current` symlink swap, service restart, health probes, and automatic rollback on failure.
- **Local Baseline Gates:**
  - `npm run typecheck`: PASSED (0 errors)
  - `npm run lint`: PASSED (0 errors, 10 warnings in frontend, 10 warnings in backend)

---

## 3. Initial Critical Findings (Confirmed in Code During Phase 0)

1. **P0 — AI Question Generator Failures & Bugs:**
   - **Topic-only `ExamAiModal` returns 0 questions:** `ExamAiModal` marks `syllabusText` as `(Optional)` and sends `{ topic, syllabusText, difficulty, count }` to `POST /api/v1/exams/:id/generate-questions`. However, `generateExamQuestions` unconditionally runs `verifyAndFilterGroundedQuestions(rawGeneratedQuestions, pages, sanitizedText)`, which drops every question as `EXCERPT_NOT_IN_SOURCE` when `syllabusText` is empty or short.
   - **HTTP 15s Request Timeout Mismatch:** `backend/src/app.js` sets `server.requestTimeout = 15000`, while `ai.generator.js` sets `timeout: 25000` per Gemini call and loops across chunks/models sequentially — causing synchronous AI endpoints to be aborted at 15s.
   - **Schema Mismatch (3–5 options vs strict 4-option MCQ):** `ai.generator.js` allows 3–5 options (`min(3).max(5)`), while `exams.service.js` `addQuestion` enforces `choicesList.length === 4`.
   - **Silent Fallback / Fake Regeneration / Hardcoded Dummy Questions in UI:** `ExamWizardStepAIReview.jsx` silently reverses options on API error during `regenerate-question`, and `handleAddMoreQuestions` fabricates hardcoded boilerplate questions instead of calling the AI provider.
   - **Error Swallowing & Missing Validation/Rate-Limiting on `/generate-questions`:** `executeWithRetry` swallows provider errors (`429`, `500`, timeouts) and falls back to generic 502; `POST /exams/:id/generate-questions` lacks Zod validation, rate limiting, and deduplication against existing exam questions.

2. **P0 — Result Release Rule Violations:**
   - `attempts.service.js` defaults `resultsReleasePolicy` to `'IMMEDIATE'` instead of enforcing release after `exam.endTime`.
   - `getAttemptResults` returns `score`, `totalMarks`, `passingMarks`, `percentage`, and `isPassed` even when `resultsReleased === false`.
   - `submitAttempt` returns the full `gradedAttempt` (including `score`) in the submit response.
   - `getStudentExams` (`exams.controller.js`) exposes `score: att?.score ?? null` in the student dashboard exam list.
   - `ExamArenaPage.jsx` displays a "View Examination Results" button immediately upon submission instead of a locked post-submit screen with a countdown to `resultsReleaseAt`.
   - Result endpoints lack `Cache-Control: no-store` and do not return HTTP `403`/`423` with `{ releaseAt }` prior to window close.
   - `submitAttempt` updates `status: 'SUBMITTED'` outside `submitAndGradeAttempt` rather than inside an atomic transaction.

3. **P1/P2 Observations:**
   - Root workspace & `online-exam-proctoring/` contain numerous stale `*.log` / `test-results-*.txt` files in working tree (mostly untracked, need audit before cleanup).
   - `scripts/ops/deploy-prod.js` deploys from local working tree rather than verifying clean `main`, and `.env` / `AWS_keys` / `proctornet-s3-service_credentials.csv` exist in parent `c:\Final year project\` (must stay untracked and never be committed).
   - UI design audit needed across all 4 roles against light-only enterprise design tokens and mobile responsiveness.
