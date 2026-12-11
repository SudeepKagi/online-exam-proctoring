# Low-Level Design (LLD) — ProctorNet Backend & Frontend Modules

## 1. Layered Module Architecture

```mermaid
flowchart LR
  Routes["*.routes.js\nAuth, Rate Limit, SEB Guard"] --> Controllers["*.controller.js\nZod Validation, Cache-Control, Staff Access"]
  Controllers --> Services["*.service.js\nBusiness Invariants, Release Lock, State Machine"]
  Services --> SqlOrRepo["*.sql.js / Prisma\nParametrized Queries, Atomic Claim Updates"]
  SqlOrRepo --> Shared["shared/\nroles.js, examAccess.js, csv.js, logging.js"]
```

- **Routes & Middleware (`backend/src/middleware/`):** `security.js` (Helmet, CORS, CSRF, `apiLimiter`, `aiLimiter`), `seb.js` (Safe Exam Browser ConfigKey/BEK verifier), `errorHandler.js` (standardized JSON `{ code, message, details }`).
- **Domain Modules (`backend/src/modules/`):** `auth`, `users`, `exams`, `attempts`, `proctoring`, `media`, `seb`, `jobs`.
- **Shared Cross-Cutting Helpers (`backend/src/shared/`):** `examAccess.js` (`canAccessExamAsStaff`, `assertStaffExamAccess`), `csv.js` (`csvCell` formula neutralization), `scheduleUtils.js` (UTC/timezone conversion & schedule bounds), `roles.js` (`ROLES`, `normalizeRole`).

---

## 2. Database Schema (ERD & Key Constraints)

```mermaid
erDiagram
  User ||--o{ Exam : "creates (createdById)"
  User ||--o{ ExamAttempt : "attempts (studentId)"
  User ||--o{ ExamAssignment : "assigned (userId)"
  Exam ||--o{ Question : "contains (examId)"
  Exam ||--o{ ExamAttempt : "has (examId)"
  ExamAttempt ||--o{ AttemptAnswer : "records (attemptId)"
  ExamAttempt ||--o{ ProctoringLog : "logs (attemptId)"

  Exam {
    uuid id PK
    string title
    string courseCode
    datetime startTime
    datetime endTime
    int durationMinutes
    enum status "DRAFT|PUBLISHED|ACTIVE|ENDED|EVALUATED"
    json proctoringConfig
  }
  ExamAttempt {
    uuid id PK
    uuid examId FK
    uuid studentId FK "UNIQUE(examId, studentId)"
    enum status "IN_PROGRESS|SUSPENDED|SUBMITTED|TIMED_OUT|TERMINATED"
    float score
    datetime startedAt
    datetime expiresAt
    datetime submittedAt
  }
  AttemptAnswer {
    bigint id PK
    uuid attemptId FK "UNIQUE(attemptId, questionId)"
    uuid questionId FK
    int selectedOptionIndex
    boolean isBookmarked
  }
```

Key constraints enforced in `backend/prisma/schema.prisma`:
- `@@unique([examId, studentId])` on `ExamAttempt` enforces strictly one attempt per student per exam.
- `@@unique([attemptId, questionId])` on `AttemptAnswer` guarantees idempotent autosave upserts.
- BigInt identity PKs (`ProctoringLog`, `AttemptAnswer`) keep append-heavy writes ordered and B-tree index friendly.

---

## 3. Domain State Machines

### Exam Status State Machine
```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> PUBLISHED : "publishExam (questions >= 1, future start, SEB valid)"
  PUBLISHED --> ACTIVE : "First student entry / window start"
  PUBLISHED --> ENDED : "Window endTime passed"
  ACTIVE --> ENDED : "Window endTime passed"
  ENDED --> EVALUATED : "Evaluation finalized"
```

### Attempt Status State Machine
```mermaid
stateDiagram-v2
  [*] --> IN_PROGRESS : "startAttempt (expiresAt = Min(now+dur, endTime))"
  IN_PROGRESS --> SUSPENDED : "Invigilator suspends"
  SUSPENDED --> IN_PROGRESS : "Invigilator resumes"
  IN_PROGRESS --> SUBMITTED : "Atomic conditional update (student submit)"
  IN_PROGRESS --> TIMED_OUT : "10s expiry worker / lazy fetch expiry / submit after deadline"
  IN_PROGRESS --> TERMINATED : "Invigilator terminates"
  SUSPENDED --> TERMINATED : "Invigilator terminates"
  SUBMITTED --> [*]
  TIMED_OUT --> [*]
  TERMINATED --> [*]
```

---

## 4. Critical Sequence Diagrams

### A. AI Question Generation (`Topic-Only` & `Document-Grounded`)
```mermaid
sequenceDiagram
  actor Faculty
  participant UI as ExamAiModal (React)
  participant Ctrl as exams.ops.controller
  participant Gen as ai.generator.js
  participant LLM as Gemini / OpenAI

  Faculty->>UI: Enter topic (+ optional notes), count (1-50), language
  UI->>Ctrl: POST /api/v1/exams/:id/generate-questions (Idempotency-Key, AbortSignal)
  Ctrl->>Ctrl: Zod validate + ownership check + fetch existing stems + deduplicate in-flight
  Ctrl->>Gen: generateExamQuestions({ topic, syllabusText, dedupeAgainstExisting: true, signal })
  Gen->>Gen: Detect mode (syllabus >= 40 chars -> document-grounded, else topic-only)
  loop Up to 2 repair retries on malformed JSON / schema violation
    Gen->>LLM: Generate strict 4-option MCQs JSON (35s timeout)
    LLM-->>Gen: JSON response (Gemini -> OpenAI failover on error)
  end
  Gen->>Gen: Grounded mode: verifyVerbatimCitation | Topic mode: strictMcqSchema + dedupe
  Gen-->>Ctrl: { questions, rejectedCount, partialSuccess, warning }
  Ctrl-->>UI: 200 OK (or mapped 422/429/503/504 without leaking secrets)
```

### B. Submit, Server Auto-Submit & Result Release Lock
```mermaid
sequenceDiagram
  actor Student
  participant Arena as ExamArenaPage / ResultsPage
  participant Ctrl as attempts.controller
  participant Svc as attempts.service
  participant DB as Supabase PostgreSQL

  Student->>Arena: Click Submit Exam
  Arena->>Ctrl: POST /api/v1/attempts/:id/submit (Idempotency-Key)
  Ctrl->>Svc: submitAttempt(attemptId, studentId)
  Svc->>DB: UPDATE exam_attempts SET status=SUBMITTED WHERE id=? AND status='IN_PROGRESS'
  Svc->>DB: submitAndGradeAttempt(attemptId) -> computes score & persists
  Svc-->>Arena: 200 { attempt (NO score), resultsReleased: false, resultsReleaseAt: exam.endTime }
  Arena-->>Student: "Submitted successfully. Results will be available after {endTime}" + Countdown

  Student->>Ctrl: GET /api/v1/attempts/:id/results (before exam.endTime)
  Ctrl->>Svc: getAttemptResults(attemptId, userId, STUDENT)
  Svc-->>Ctrl: { resultsReleased: false, releaseAt, serverTime }
  Ctrl-->>Student: HTTP 423 RESULTS_LOCKED { releaseAt, serverTime } (Cache-Control: no-store)

  Note over Arena,Ctrl: Once serverTime >= exam.endTime (countdown hits 0)
  Arena->>Ctrl: GET /api/v1/attempts/:id/results
  Ctrl-->>Student: HTTP 200 { resultsReleased: true, attempt.score, questions[] }
```

### C. Face Verification & Live Invigilator Monitoring
```mermaid
sequenceDiagram
  actor Student
  actor Invigilator
  participant API as Node API + Socket.IO
  participant S3 as AWS S3
  participant Rekog as AWS Rekognition

  Student->>API: Upload verification frame + consent
  API->>S3: Store private snapshot key (live/{examId}/{attemptId}/camera.webp)
  API->>Rekog: CompareFaces(referencePhoto, liveCapture)
  Rekog-->>API: Similarity score + faceVerified status
  Invigilator->>API: WSS inv:join { examId } -> assertStaffExamAccess(examId, user)
  API-->>Invigilator: Periodic roster coalesced snapshots & integrity violation stream
```

---

## 5. Error Taxonomy, Concurrency & Async Jobs Policy

| Code | HTTP | Meaning |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | Zod schema failure with field `details[]`. |
| `TOKEN_REQUIRED` / `TOKEN_INVALID` | 401 | Missing, tampered, or expired JWT on protected route. |
| `FORBIDDEN` | 403 | Role or horizontal ownership mismatch (`assertStaffExamAccess`). |
| `ATTEMPT_ALREADY_EXISTS` / `ATTEMPT_EXPIRED` | 409 | Duplicate attempt start blocked by DB unique key, or mutation after deadline. |
| `RESULTS_LOCKED` | 423 | Student requested results before `exam.endTime` (`{ releaseAt, serverTime }`). |
| `AI_NO_VALID_QUESTIONS` | 422 | No valid unique MCQs survived schema & deduplication filtering. |
| `AI_RATE_LIMITED` | 429 | Per-user `aiLimiter` or upstream LLM rate limit hit. |
| `AI_PROVIDER_UNAVAILABLE` / `AI_TIMEOUT` | 503 / 504 | Configured AI provider unavailable or timed out after retries. |

- **Concurrency & Idempotency:** Exam submissions execute conditional atomic updates (`WHERE status = 'IN_PROGRESS'`), answer saves upsert on `UNIQUE(attempt_id, question_id)`, and synchronous AI generation uses an in-flight promise map + 30s LRU `Idempotency-Key` response cache.
- **Postgres Transactional Outbox / Job Tracking (`QUEUE_DRIVER=postgres`):** Batch PDF wizard generation jobs (`ai.jobs.service.js`) and server deadline expiration sweeps (`autoSubmitExpiredAttempts` every `10s`) track persistent status cleanly across process restarts without requiring RabbitMQ/Redis.
- **Role Access Policy Before Window Ends:** Live progress counts, submitted statuses, and integrity incident logs are visible to authorized `INVIGILATOR`, `FACULTY` (exam owner/assigned), and `ADMIN`; per-student finalized score and answer-key review are permitted to `FACULTY` owners and `ADMIN` for institutional oversight while strictly locked (`423`) for `STUDENT` until `serverNow >= exam.endTime`.
