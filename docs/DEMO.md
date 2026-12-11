# ProctorNet Live Demo Script & Operations Runbook

## 1. Pre-Demo Checklist (30 Minutes Before Presentation)

1. Verify live health and readiness:
   ```bash
   curl -sSf https://proctornet.duckdns.org/healthz
   curl -sSf https://proctornet.duckdns.org/health
   node scripts/ops/smoke-live.js
   ```
2. Reset/refresh the idempotent 10-minute demo exam window on the EC2 server via AWS SSM (never touches existing production exams or user accounts):
   ```powershell
   aws ssm send-command --region ap-south-1 --instance-ids i-0d242d962823f0a89 `
     --document-name "AWS-RunShellScript" `
     --parameters '{\"commands\":[\"cd /opt/proctornet/current && DEMO_PASSWORD=\\\"<DEMO_PASSWORD>\\\" DEMO_WINDOW_MINUTES=10 node --env-file=/opt/proctornet/shared/.env scripts/ops/seed-demo.js\"]}'
   ```
3. Confirm Chrome camera/microphone permissions work cleanly (`https://proctornet.duckdns.org/student/dashboard` -> `Check your computer`).

---

## 2. Demo Accounts (`demo.*@proctornet.local`)

| Role | Email | Portal Route | Purpose |
| --- | --- | --- | --- |
| **Faculty** | `demo.faculty@proctornet.local` | `/faculty/exams` | AI MCQ generation, manual authoring, Publish exam |
| **Student** | `demo.student@proctornet.local` | `/student/dashboard` | Pre-check, Exam arena, Submit -> Result lock countdown |
| **Invigilator** | `demo.invigilator@proctornet.local` | `/invigilator/console` | Live candidate progress, violation stream |
| **Admin** | `demo.admin@proctornet.local` | `/admin/dashboard` | User approvals, Institutional exams, SEB status |

> Credentials use the `DEMO_PASSWORD` supplied when executing `scripts/ops/seed-demo.js`.

---

## 3. 10-Minute Live Walkthrough

### Minute 0–3: Faculty AI Question Generation & Publish
1. Sign in as **Faculty** (`demo.faculty@proctornet.local`) at `/faculty/login`.
2. Open `[DEMO] AI Synthesis Sandbox` -> click **AI Generate Questions**.
3. Enter Topic: `"Operating Systems Process Scheduling"`, leave notes empty (or paste short notes), choose `5` questions, `MEDIUM`, `English`, and click **Generate Questions Preview**.
   - Expected: Skeleton loader appears with **Cancel** button; Gemini returns 5 valid 4-option MCQs with inline **Edit** and **Discard** preview controls.
4. Click **Insert Questions into Exam**, then click **Publish Exam**.

### Minute 3–7: Student Attempt, Autosave & Result-Release Lock
1. Open an Incognito Chrome window -> sign in as **Student** (`demo.student@proctornet.local`).
2. Click **Check your computer** to confirm green hardware/camera status.
3. Start **`[DEMO] Live Verification Quiz`** (open right now for 10 minutes).
4. In Exam Arena:
   - Point out server-synced sticky timer, question palette, and `< Previous` / `Bookmark` / `Save & Next` controls.
   - Select answers on Q1–Q3; observe `"Saved"` badge updating automatically.
5. Click **Submit Exam** -> **Confirm**.
   - **Key Demonstration:** Post-submit screen states **`"Submitted successfully. Results will be available after {windowEndsAt}"`** with a live countdown timer. There is **no numeric score or "View Examination Results" button**.
6. Deep-link directly to `/student/exams` -> completed table shows `"Results locked"`, and clicking **Release Status** displays the institutional **Results Locked Until Window Ends** countdown screen (backed by HTTP `423 RESULTS_LOCKED` + `Cache-Control: no-store`).

### Minute 7–9: Invigilator & Admin Oversight
1. Switch to **Invigilator** (`/invigilator/login`) -> `/invigilator/console`.
2. Select **`[DEMO] Live Verification Quiz`** -> view live `SUBMITTED` counter and violation stream.
3. Switch to **Admin** (`/admin/login`) -> `/admin/dashboard` & `/admin/exams` to show system health (`Storage: OK`), user directory, and institutional SEB controls.

### Minute 9–10: Window Close -> Automatic Score Unlock
1. Return to the **Student** countdown screen when the 10-minute window ends (`00:00`).
2. Screen **automatically refreshes** from HTTP `423` -> HTTP `200`, revealing the exact computed score (`+2`, `-0.5`, `0` unattempted) and question-by-question answer key review.

---

## 4. Rollback Plan & Emergency Recovery

- **Last-Known-Good Tag:** `last-known-good-pre-demo` (tagged on `main` prior to release).
- **Previous Live Release Commit:** `c5722a9` (`release-e4813d946520864be4d471c39f587f3ccea9ec0a`).
- **Pre-Upgrade Database Snapshot:** `s3://proctornet-storage-prod-858109978489/backups/postgres/proctornet_backup_20261211_090908.sql.gz`.

### Emergency Redeploy Previous Release via SSM
```bash
git checkout last-known-good-pre-demo
node scripts/ops/deploy-prod.js --force
```
Or check live service health directly via SSM:
```bash
node scripts/ops/smoke-prod.js
```
