# High-Level Design (HLD) — ProctorNet Enterprise Examination Platform

## 1. System Context Diagram

ProctorNet serves four primary roles over HTTPS/WSS behind Caddy TLS termination, integrating with Supabase PostgreSQL, AWS S3, AWS Rekognition, and Google Gemini (with OpenAI failover) for grounded AI MCQ synthesis.

```mermaid
flowchart LR
  Student["Student Browser / SEB"] -->|HTTPS / WSS| Caddy["Caddy 2 TLS Edge (:80/:443)"]
  Faculty["Faculty Author"] -->|HTTPS| Caddy
  Invigilator["Live Invigilator"] -->|HTTPS / WSS| Caddy
  Admin["Institution Admin"] -->|HTTPS| Caddy

  Caddy -->|Static SPA dist| SPA["React 19 + Vite SPA"]
  Caddy -->|/api/*, /socket.io/*, /health*| API["Node.js + Express API (:5000)"]

  API -->|Prisma + Parametrized SQL| PG["Supabase PostgreSQL (ap-southeast-1)"]
  API -->|Presigned URLs & Snapshots| S3["AWS S3 (proctornet-storage-prod)"]
  API -->|CompareFaces / DetectFaces| Rekog["AWS Rekognition (ap-south-1)"]
  API -->|JSON MCQ Synthesis| Gemini["Google Gemini API"]
  API -->|Failover LLM| OpenAI["OpenAI API (Optional)"]
```

---

## 2. Container & Component Architecture (Production Topology)

Running on AWS EC2 (`i-0d242d962823f0a89`, `ap-south-1`) under `systemd` (`proctornet.service` + `caddy.service`):

```mermaid
flowchart TB
  subgraph EC2["AWS EC2 Host (Ubuntu, ap-south-1)"]
    Caddy["Caddy Reverse Proxy\nTLS + HTTP/2 + Cache Headers"]
    Dist["Static Bundle\nfrontend/dist (Vite/Tailwind)"]
    subgraph NodeProc["proctornet.service (Node.js :5000, Internal :9100)"]
      Express["Express Router + Security Middleware\nHelmet, CORS, CSRF, Rate Limiters"]
      SocketIO["Socket.IO Server\nIn-Memory Presence & Roster Coalescer"]
      Workers["Background Workers\nExpired Attempt Auto-Submit (10s)\nRetention Cleanup"]
      Cache["Bounded LRU In-Memory Cache\n(CACHE_DRIVER=memory)"]
    end
  end

  Caddy --> Dist
  Caddy --> Express
  Caddy --> SocketIO
  Express --> Cache
  Express --> PG[(Supabase PostgreSQL)]
  Workers --> PG
  Express --> S3[(AWS S3)]
  Express --> Rekog[AWS Rekognition]
  Express --> Gemini[Google Gemini]
```

> **Topology Verification Note:** Production runs with `APP_PROFILE=lite`, `CACHE_DRIVER=memory`, `QUEUE_DRIVER=postgres`, `MEDIA_DRIVER=snapshot`, `FACE_DRIVER=rekognition`, `START_WORKERS=true`. No Docker daemon, Redis broker, RabbitMQ broker, or external Flask microservice is deployed on the EC2 host.

---

## 3. Exam Lifecycle Data Flow

```mermaid
flowchart TD
  F1[Faculty creates draft & authors/generates MCQs] -->|POST /exams/:id/generate-questions| AI[AI Engine: Topic-Only or Document-Grounded]
  AI --> F2[Faculty reviews, edits & publishes exam]
  F2 -->|POST /exams/:id/publish| Pub[(Exam Status = PUBLISHED)]
  Pub --> S1[Student completes Pre-Exam Check & Consent]
  S1 -->|POST /attempts/exams/:id/start| Att[(Attempt IN_PROGRESS\nexpiresAt = Min startedAt+dur, endTime)]
  Att -->|PUT /attempts/:id/answers| Save[(Idempotent Answer Upsert + Offline IndexedDB Queue)]
  Save -->|POST /attempts/:id/submit OR 10s Server Sweep| Grade[Atomic Grade & Lock Score\nstatus = SUBMITTED or TIMED_OUT]
  Grade -->|Before exam.endTime| Locked["HTTP 423 RESULTS_LOCKED\nStudent sees releaseAt + live countdown"]
  Grade -->|After exam.endTime| Unlocked["HTTP 200 Results + Breakdown\nAutomatic unlock on server clock"]
```

---

## 4. Security Model & Non-Functional Requirements

| Concern | Implementation Strategy |
| --- | --- |
| **Authentication & Session Hygiene** | `httpOnly` JWT access/refresh cookies; non-error `/api/v1/auth/session` probe for public UI hydration (`200`), strict `401` on `/auth/me` and protected routes; revocation/suspension cache (`10s` TTL). |
| **Authorization & IDOR Prevention** | Canonical lowercase roles (`ROLES`: `admin`, `faculty`, `student`, `invigilator`). Shared `assertStaffExamAccess(examId, user)` enforced across HTTP routes (`getExamAttempts`, `exportResultsCsv`, `getAttemptIncidents`, `updateAttemptReview`, `exportAttemptIncidentsCsv`) and WebSocket `staffHandlers` (`inv:join`). |
| **Zero Leakage Result-Release Rule** | Authoritative server deadline (`expiresAt <= exam.endTime`) and release lock (`resultsReleaseAt = exam.endTime`). Before `serverNow >= endTime`, student endpoints strip `score`, `correctOptionIndex`, and question breakdowns across `submitAttempt`, `getAttemptState`, `getStudentExams`, `getExamById`, and `exportUserData`; `/results` returns `423 RESULTS_LOCKED` + `Cache-Control: no-store`. |
| **Campus NAT Rate Limiting** | `apiLimiter` keys authenticated traffic by `userId` (`1800/15m`) so campus labs sharing one public IP are never blocked; dedicated `loginLimiter` (`15/15m` per account) and `aiLimiter` (`25/15m` per Faculty, `60/15m` Admin). |
| **Failure-Mode & Scaling Analysis** | In-memory LRU TTL caches (`EXAM_CACHE_TTL_MS=10000`) shield Supabase from read storms on exam start; bounded AI timeouts (`35s` upstream, `90s` Express `requestTimeout`) + Gemini-to-OpenAI failover + offline `IndexedDB`/localStorage answer buffering protect candidates on transient network drops; internal `:9100/readyz` drives blue-green/atomic symlink health checks and instant SSM rollback. |
