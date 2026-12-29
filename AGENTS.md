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
- **Phase 2 — AI Capture, Evidence Vault & Claim Bundles**: **Implemented, awaiting owner
  live verification & sign-off**.
  - Shipped:
    - R2 Evidence Vault API (`functions/api/items/[id]/attachments/index.ts`,
      `functions/api/items/[id]/attachments/[attachmentId].ts`) with MIME allowlist, 15 MB cap,
      inline preview + download, delete, and automatic R2 cleanup on `DELETE /api/items/:id`.
    - Server-side Gemini AI extraction endpoint (`functions/api/extract.ts`) using `GEMINI_API_KEY`
      Cloudflare Pages secret (default model `gemini-2.5-flash`, overridable via `GEMINI_MODEL`),
      supporting `purchase` (email text, PDF invoice, screenshot, paper receipt photo; multi-item
      splitting; strict Zod validation + PAN stripping) and `serial` (box/device sticker OCR).
      `GET /api/health` now also reports `ai: 'ok' | 'unconfigured'`.
    - Claim Bundle `.zip` endpoint (`functions/api/items/[id]/bundle.ts`) using `fflate` to
      package `claim-packet.md` + all attached R2 files for the item.
    - Frontend: `EvidenceVault.tsx` (upload, inline image/PDF preview, download, delete, Snap
      Serial Sticker OCR, clickable missing-doc pills in Claim-Readiness), `AiCaptureView.tsx`
      (email/PDF/photo capture + multi-item order splitter sharing one receipt + preset/card
      auto-matching), Serial Sticker OCR in `ItemForm.tsx`, and **Download Bundle (.zip)** on
      every coverage layer in `ItemDetail.tsx`.
  - Verification so far: `npm run typecheck`, `npm test`, `npm run build`, and
    `npm run cf:build:functions` all passed locally; live Edge + iPad Safari verification and
    `GEMINI_API_KEY` Cloudflare Pages secret setup remain for owner sign-off.
- Test count: **27** (`tests/schemas.test.ts`: 6, `tests/api.test.ts`: 6,
  `tests/coverageEngine.test.ts`: 6, `tests/claimPacket.test.ts`: 3, `tests/phase2.test.ts`: 6) —
  all passing.

## Where work picks up next

- Owner sets `GEMINI_API_KEY` secret on the `warranty-tracker` Cloudflare Pages project and
  completes live **Edge** + **iPad Safari** verification for Phase 2 (plus deferred Phase 0/1
  live checks: Cloudflare Access sign-in, D1/R2/AI health in `Presets & Settings`, core item &
  vault flow, online email/PDF AI capture + multi-item split, in-person receipt + serial photo
  capture, R2 preview/delete, and `.zip` Claim Bundle download).
- Once Phase 2 is signed off, begin **Phase 3 — Proactive Alert Worker & Claim Tracking**
  (audit/plan first): Cloudflare Cron Worker evaluating deadlines in `America/Chicago` with
  `alert_log` deduplication and **Email** delivery containing embedded LLM Claim Packets, plus
  active claim/return tracking fields and full JSON + attachments backup/restore.

## Layout

- `SPEC.md`: product specification, data model, architecture, and phased roadmap.
- `AGENTS.md`: project state, handoff, and rules.
- `CLAUDE.md`: single-line pointer `@AGENTS.md`.
- `wrangler.toml`: Cloudflare Pages + D1 (`DB`) + R2 (`VAULT`) bindings.
- `migrations/0001_initial.sql`: D1 SQLite schema for presets, items, attachments, coverage layers,
  and alert log.
- `shared/schemas.ts`, `shared/starterPresets.ts`, `shared/coverageEngine.ts`,
  `shared/claimReadiness.ts`, `shared/claimPacket.ts`: Shared Zod schemas (including Phase 2
  extraction schemas), starter presets, coverage calculation engine, readiness checks, and
  Markdown LLM Claim Packet generator.
- `functions/_lib/`: Shared Pages Functions env types, JSON/Zod HTTP helpers, and D1 row mappers.
- `functions/api/`: `health.ts`, `extract.ts`, `cards/`, `retailers/`, `plans/`, and `items/`
  (`index.ts`, `[id].ts`, `[id]/actions.ts`, `[id]/bundle.ts`, `[id]/attachments/index.ts`,
  `[id]/attachments/[attachmentId].ts`).
- `src/`: React app (`App.tsx`, `api/client.ts`, `components/HomeActionQueue.tsx`,
  `components/VaultView.tsx`, `components/AiCaptureView.tsx`, `components/ItemForm.tsx`,
  `components/ItemDetail.tsx`, `components/EvidenceVault.tsx`, `components/CoverageTimeline.tsx`,
  `components/ClaimPacketModal.tsx`, `components/PaymentCardsTab.tsx`,
  `components/RetailersTab.tsx`, `components/PlansTab.tsx`, `components/BuildFooter.tsx`,
  `styles.css`).
- `tests/`: Vitest unit tests (`schemas.test.ts`, `api.test.ts`, `coverageEngine.test.ts`,
  `claimPacket.test.ts`, `phase2.test.ts`).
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
- 2026-12-28: Implemented Phase 2 (R2 Evidence Vault upload/preview/delete, server-side Gemini AI
  capture & serial sticker OCR, multi-item order splitting, and `.zip` Claim Bundle downloads;
  awaiting owner `GEMINI_API_KEY` setup and live Edge + iPad Safari verification).
