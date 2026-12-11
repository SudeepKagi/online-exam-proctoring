# Contributing to ProctorNet

## Development Setup

1. Install Node.js (see `.nvmrc`) and dependencies:
   ```bash
   npm install
   ```
2. Copy environment templates (`cp .env.example .env`) and configure PostgreSQL, JWT secrets (32+ chars), and optional AI/AWS keys.
3. Apply Prisma schema migrations and start development servers:
   ```bash
   npm run db:migrate
   npm run dev
   ```

## Branch & Commit Policy

- Create feature/fix branches off `main` (`fix/...`, `feat/...`, `docs/...`). Never push directly to `main`.
- Follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `test:`, `chore:`), enforced by `commitlint` + Husky.
- Keep commits small, single-purpose, and never commit `.env` files, keys, backups, or `*.log` artifacts.

## Verification Gates Before PR

All of the following must pass with 0 errors:

```bash
npm run typecheck
npm run lint
npm --workspace=frontend run build
npm run docs:check
```

Run backend tests (`npm --workspace=backend run test`) and Playwright E2E specs (`npm run test:e2e`) when PostgreSQL (`DATABASE_URL`) is available.

## UI & Domain Invariants

- Strictly adhere to `.agent/specs/DESIGN.md` (Light-Only Enterprise canvas `#fbfcfd`, weights `360`–`500`, single `#5266eb` primary action per view/group).
- Never leak `correctOptionIndex` or student numeric `score` before `exam.endTime`.
- All staff endpoints and WebSocket rooms must enforce `assertStaffExamAccess(examId, user)`.
