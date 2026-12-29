# AGENTS.md

Warranty Tracker: a private web app for tracking online and in-person purchases, monitoring free
return windows, manufacturer warranties, 3rd-party protection plans, and credit card extended
warranties, and generating ready-to-paste LLM Claim Packets so claims can be initiated with zero
digging. Hosted on Cloudflare Pages + Pages Functions + D1 + R2 behind Cloudflare Access, with a
Cloudflare Cron Worker for proactive alerts.

Read `SPEC.md` and `C:\dev\dev-backup-scripts\AGENTS-global.md` before starting work.

## Status (as of 2026-12-28)

- **Phase 0 — Foundation & Hosting**: **Signed off** by owner on 2026-12-28 (commit `608bbbf`).
- **Phase 1 — Core Tracker, Coverage Engine & LLM Claim Packet**: **Signed off** by owner on
  2026-12-28 (commit `408e444`).
- **Phase 2 — AI Capture, Evidence Vault & Claim Bundles**: **Signed off** by owner on 2026-12-28
  (implementation commits `148485b`, `af34dd0`).
  - Shipped: R2 Evidence Vault API (`functions/api/items/[id]/attachments/` + R2 cleanup on item
    delete), server-side Gemini extraction endpoint (`functions/api/extract.ts`, `GEMINI_API_KEY`
    Pages secret, default `gemini-2.5-flash`, `purchase` + `serial` modes with strict Zod
    validation & PAN stripping, `ai` status in `/api/health`), `.zip` Claim Bundle endpoint
    (`functions/api/items/[id]/bundle.ts` via `fflate`), and frontend `EvidenceVault.tsx`,
    `AiCaptureView.tsx` (multi-item splitting sharing one receipt + preset/card auto-matching),
    Serial Sticker OCR in `ItemForm.tsx`/`ItemDetail.tsx`, and **Download Bundle (.zip)** buttons.
  - Verification: `npm run typecheck`, `npm test` (27/27), `npm run build`, `npm ci`,
    `npm run cf:build:functions` (routes inspected), and unauthenticated `302` to Cloudflare Access
    on `/`, `/api/items`, and `/api/extract` passed. Owner verified live deployment in Edge:
    `D1: ok · R2: ok · Gemini AI: ok · Build af34dd0` behind Cloudflare Access. (End-to-end live
    AI extraction, R2 file preview/delete, `.zip` download, and iPad Safari checks were deferred by
    owner at sign-off.)
- **Phase 3 — Proactive Alert Worker & Claim Tracking**: **Implemented, awaiting owner live
  verification & sign-off** (2026-12-28).
  - Shipped: shared alert evaluation & email renderer (`shared/alertEngine.ts`, DST-safe 8:00 AM
    `America/Chicago` hour guard, `return_7d`/`return_2d`/`return_0d`/`warranty_30d`/`warranty_7d`/
    `refund_watchdog_10d`, deterministic `dedupe_key`, embedded LLM Claim Packet + deep links),
    standalone Cloudflare Cron Worker (`workers/alerts/` bound to `warranty-tracker-db` +
    Cloudflare Email Sending `EMAIL` binding, `workers_dev = false`, observability logs & traces
    enabled), Pages Functions `GET /api/alerts`, `GET /api/backup/export` (`.zip` with `backup.json`
    + R2 files), `POST /api/backup/restore` (merge/replace), `update_claim` action, and UI for
    **Open Warranty Claim**, editable **Active Claim / Return Tracking**, Refund Watchdog (≥ 10d)
    & Open Claims in Home Action Queue, email deep-link confirmation banner, and **Alerts & Backup**
    tab under Presets & Settings.
  - Verification: `npm run typecheck`, `npm test` (33/33), `npm run build`,
    `npm run cf:build:functions` (routes inspected), and `npm run alerts:dry-run` (Worker dry-run
    with `env.EMAIL` and `env.DB`) all passed. Live Cron Worker deployment, Cloudflare Email Sending
    domain/secret setup, real email delivery, and live Edge verification pending owner steps.
- Test count: **33** (`tests/schemas.test.ts`: 6, `tests/api.test.ts`: 6,
  `tests/coverageEngine.test.ts`: 6, `tests/claimPacket.test.ts`: 3, `tests/phase2.test.ts`: 6,
  `tests/phase3.test.ts`: 6) — all passing.

## Where work picks up next

- Complete **Phase 3 live verification & sign-off**:
  1. Onboard sending domain/subdomain in Cloudflare Email Sending and verify recipient address.
  2. Deploy `workers/alerts/` (`npm run alerts:deploy`) and configure Worker secrets
     (`ALERT_TO_EMAIL`, `ALERT_FROM_EMAIL`, `APP_BASE_URL`).
  3. Trigger a live test alert email (verify ready-to-paste Claim Packet + deep links + zero
     duplicate sends) and verify Pages live build footer, Active Claim tracking, and `.zip`
     Backup/Restore behind Cloudflare Access.
- After Phase 3 sign-off, begin **Phase 4 — Power-User Extensions** (audit/plan first):
  - Dual-auth `/mcp` endpoint (static bearer token + OAuth 2.1 with PKCE S256, DCR + static client
    fallback, `/.well-known/oauth-*`, audience binding, least-privilege scopes, refresh token
    rotation, and 3-app Cloudflare Access layout on the custom domain).
  - Optional private email-forwarding capture inbox (Cloudflare Email Routing → Worker → Needs
    Review queue).

## Layout

- `SPEC.md`: product specification, data model, architecture, and phased roadmap.
- `AGENTS.md`: project state, handoff, and rules.
- `CLAUDE.md`: single-line pointer `@AGENTS.md`.
- `wrangler.toml`: Cloudflare Pages + D1 (`DB`) + R2 (`VAULT`) bindings.
- `migrations/0001_initial.sql`: D1 SQLite schema for presets, items, attachments, coverage layers,
  and alert log.
- `shared/schemas.ts`, `shared/starterPresets.ts`, `shared/coverageEngine.ts`,
  `shared/claimReadiness.ts`, `shared/claimPacket.ts`, `shared/alertEngine.ts`: Shared Zod schemas
  (including Phase 2 extraction & Phase 3 alert/backup schemas), starter presets, coverage
  calculation engine, readiness checks, Markdown LLM Claim Packet generator, and DST-safe alert
  evaluation + email renderer.
- `workers/alerts/`: Standalone Cloudflare Cron Worker (`wrangler.toml`, `src/index.ts`) bound to
  D1 (`DB`) and Cloudflare Email Sending (`EMAIL`), running daily at 8:00 AM `America/Chicago`.
- `functions/_lib/`: Shared Pages Functions env types, JSON/Zod HTTP helpers, and D1 row mappers.
- `functions/api/`: `health.ts`, `extract.ts`, `alerts/index.ts`, `backup/export.ts`,
  `backup/restore.ts`, `cards/`, `retailers/`, `plans/`, and `items/` (`index.ts`, `[id].ts`,
  `[id]/actions.ts`, `[id]/bundle.ts`, `[id]/attachments/index.ts`,
  `[id]/attachments/[attachmentId].ts`).
- `src/`: React app (`App.tsx`, `api/client.ts`, `components/HomeActionQueue.tsx`,
  `components/VaultView.tsx`, `components/AiCaptureView.tsx`, `components/ItemForm.tsx`,
  `components/ItemDetail.tsx`, `components/EvidenceVault.tsx`, `components/CoverageTimeline.tsx`,
  `components/ClaimPacketModal.tsx`, `components/PaymentCardsTab.tsx`,
  `components/RetailersTab.tsx`, `components/PlansTab.tsx`, `components/AlertsAndBackupTab.tsx`,
  `components/BuildFooter.tsx`, `styles.css`).
- `tests/`: Vitest unit tests (`schemas.test.ts`, `api.test.ts`, `coverageEngine.test.ts`,
  `claimPacket.test.ts`, `phase2.test.ts`, `phase3.test.ts`).
- `public/`: `_headers`, `manifest.webmanifest`, `favicon.svg`.

## Rules (do not regress)

- Never store full payment card numbers (PAN); store only card nickname, issuer, network, and last
  4 digits (`^\d{4}$`, enforced in both Zod and D1 CHECK constraint).
- Public-repo safety: never commit personal names, emails, real receipts, serial numbers, custom
  domain hostnames, or secrets. Use invented/generic fixtures in tests.
- Every deployed build must display the non-printing footer `Build <7-char sha>`.
- Never leave the live app or API routes unauthenticated internet-reachable; verify 302 to
  Cloudflare Access on `/` and `/api/*` before calling any deploy done.
- Never add a root catch-all `functions/[[path]].js` alongside `functions/index.js`.
- Default git branch is `master`, never `main`.

## Working rules

- Follow `C:\dev\dev-backup-scripts\AGENTS-global.md` for phasing, commits, verification, and
  Cloudflare Pages gotchas.
- Update `AGENTS.md` in the same commit as the work it describes.

## Environment

- Windows 11, PowerShell 5.1 (no `&&` chaining), Microsoft Edge (desktop), iPad Safari (secondary).
- Node v26.15.1 / npm 11.21.3 locally; Cloudflare Pages builds with Node 22 / npm 10.9.9
  (`npm ci`). Note: `npm install` on npm 11 can prune optional peer-dependency entries (such as
  `vitest@5.1.2`) that npm 10's `npm ci` requires in `package-lock.json` — verify lockfile diffs
  when adding dependencies.
- Timezone: `America/Chicago`.

## Decided: do not raise again

*(None yet.)*

## History

- 2026-12-28: Initialized standalone repository at `C:\dev\warranty_tracker` with day-one files and
  initial `SPEC.md`.
- 2026-12-28: Completed Phase 0 implementation (scaffold, D1 schema & remote migration, R2 bucket,
  Pages Functions CRUD API, Presets UI, Cloudflare Pages + Access provisioning).
- 2026-12-28: Completed and signed off Phase 1 (Items & Actions API, stacked coverage engine,
  Claim-Readiness, LLM Claim Packet generator, Home Action Queue, Vault, and Coverage Timeline UI;
  live Edge verification deferred by owner).
- 2026-12-28: Completed and signed off Phase 2 (R2 Evidence Vault upload/preview/delete,
  server-side Gemini AI capture & serial sticker OCR, multi-item order splitting, and `.zip` Claim
  Bundle downloads; owner verified live `D1: ok · R2: ok · Gemini AI: ok · Build af34dd0` behind
  Cloudflare Access).
- 2026-12-28: Implemented Phase 3 (DST-safe Cron Alert Worker with Cloudflare Email Sending,
  Active Claim / Return tracking UI & deep-link confirmations, Refund Watchdog surfacing,
  `GET /api/alerts`, and full `.zip` D1+R2 Backup/Restore; 33/33 unit tests passing).
