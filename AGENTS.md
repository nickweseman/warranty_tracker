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
  2026-12-28 (implementation commit `408e444`). Live Edge browser verification behind Cloudflare
  Access was deferred by owner (unverified in browser; unauthenticated `302` to Access on `/` and
  `/api/items` verified via `curl`, compiled Pages Functions routes verified via
  `cf:build:functions`).
  - Shipped: shared Zod item/layer/action schemas (`shared/schemas.ts`), `America/Chicago`
    stacked coverage engine (`shared/coverageEngine.ts` — merchant return + holiday rollover,
    card return/purchase protection, manufacturer warranty, concurrent/stacked 3rd-party plans,
    auto-stacked card extended warranty capped at `min(mfgMonths, extraYears * 12)`),
    Claim-Readiness evaluator (`shared/claimReadiness.ts`), tailored Markdown LLM Claim Packet
    generator (`shared/claimPacket.ts`), `/api/items` + `/api/items/:id` +
    `/api/items/:id/actions` Pages Functions, and Home Action Queue, searchable/filterable Vault,
    Add/Edit Item form, and Item Detail with visual Coverage Timeline & 1-click Copy Claim Packet.
- Test count: **21** (`tests/schemas.test.ts`: 6, `tests/api.test.ts`: 6,
  `tests/coverageEngine.test.ts`: 6, `tests/claimPacket.test.ts`: 3) — all passing.

## Where work picks up next

- Begin **Phase 2 — AI Capture, Evidence Vault & Claim Bundles** (audit/plan first for owner
  sign-off per `AGENTS-global.md`):
  - R2 attachment upload/preview/delete (`/api/items/:id/attachments` and
    `/api/items/:id/attachments/:attachmentId`) wired to the `VAULT` R2 bucket and `attachments` D1
    table (already provisioned in `0001_initial.sql`).
  - Server-side Gemini extraction endpoint (API key stored as Cloudflare Pages secret; strict Zod
    validation; user-triggered only) for pasted order confirmation emails, PDF invoices, receipt
    photos, and serial number sticker photos; multi-item order splitting sharing one receipt/order.
  - **Download Claim Bundle (.zip)** packaging `claim-packet.md` + attached R2 vault files.
  - Update Claim-Readiness UI to show real R2 attachment status and allow uploading missing docs
    directly from Item Detail.
- Note for next session: Owner deferred live Edge verification for Phases 0 and 1, so include
  confirming Cloudflare Access sign-in, D1/R2 health (`Presets & Settings`), and core item/vault
  flows alongside Phase 2 Edge + iPad/mobile Safari verification.

## Layout

- `SPEC.md`: product specification, data model, architecture, and phased roadmap.
- `AGENTS.md`: project state, handoff, and rules.
- `CLAUDE.md`: single-line pointer `@AGENTS.md`.
- `wrangler.toml`: Cloudflare Pages + D1 (`DB`) + R2 (`VAULT`) bindings.
- `migrations/0001_initial.sql`: D1 SQLite schema for presets, items, attachments, coverage layers,
  and alert log.
- `shared/schemas.ts`, `shared/starterPresets.ts`, `shared/coverageEngine.ts`,
  `shared/claimReadiness.ts`, `shared/claimPacket.ts`: Shared Zod schemas, starter presets,
  coverage calculation engine, readiness checks, and Markdown LLM Claim Packet generator.
- `functions/_lib/`: Shared Pages Functions env types, JSON/Zod HTTP helpers, and D1 row mappers.
- `functions/api/`: `health.ts`, `cards/`, `retailers/`, `plans/`, and `items/` (`index.ts`,
  `[id].ts`, `[id]/actions.ts`) CRUD endpoints.
- `src/`: React app (`App.tsx`, `api/client.ts`, `components/HomeActionQueue.tsx`,
  `components/VaultView.tsx`, `components/ItemForm.tsx`, `components/ItemDetail.tsx`,
  `components/CoverageTimeline.tsx`, `components/ClaimPacketModal.tsx`,
  `components/PaymentCardsTab.tsx`, `components/RetailersTab.tsx`, `components/PlansTab.tsx`,
  `components/BuildFooter.tsx`, `styles.css`).
- `tests/`: Vitest unit tests (`schemas.test.ts`, `api.test.ts`, `coverageEngine.test.ts`,
  `claimPacket.test.ts`).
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
- Node v26.15.1 / npm 11.21.3.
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
