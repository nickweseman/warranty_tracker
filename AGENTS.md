# AGENTS.md

Warranty Tracker: a private web app for tracking online and in-person purchases, monitoring free
return windows, manufacturer warranties, 3rd-party protection plans, and credit card extended
warranties, and generating ready-to-paste LLM Claim Packets so claims can be initiated with zero
digging. Hosted on Cloudflare Pages + Pages Functions + D1 + R2 behind Cloudflare Access, with a
Cloudflare Cron Worker for proactive alerts.

Read `SPEC.md` and `C:\dev\dev-backup-scripts\AGENTS-global.md` before starting work.

## Status (as of 2026-12-28)

- **Phase 0 — Foundation & Hosting** implemented and deployed to Cloudflare Pages behind Cloudflare
  Access (pending owner verification in Edge):
  - Vite + React 19 + TypeScript (strict) + Vitest + Zod scaffold with non-printing `Build <sha>`
    footer, `public/_headers` (`no-cache` on HTML), and stale-asset reload guard.
  - D1 database (`warranty-tracker-db`) and R2 bucket (`warranty-tracker-vault`) provisioned;
    `migrations/0001_initial.sql` applied to remote D1 (all core Phase 0–3 tables created).
  - Pages Functions API under `functions/api/` (`/api/health`, `/api/cards`, `/api/retailers`,
    `/api/plans`) with strict Zod validation (rejecting full PAN; `last4` must be 4 digits).
  - Responsive Presets & Settings UI for Payment Card Profiles, Retailer Presets (with 1-click
    generic starter loader), and 3rd-Party Plan Templates (with 1-click generic starter loader).
  - Cloudflare Pages project (`warranty-tracker`) linked to `master` with D1/R2 bindings, custom
    domain attached, and Cloudflare Access (Self-hosted, One-time PIN only, owner-only policy,
    instant auth, 1-month session) covering both the custom domain and `*.pages.dev`.
- Test count: **11** (`tests/schemas.test.ts`: 6, `tests/api.test.ts`: 5) — all passing.

## Where work picks up next

- After owner verifies Phase 0 live on the custom domain in Edge (sign-in via Access, presets CRUD
  persists across reload, `Build <sha>` footer matches pushed commit), begin **Phase 1 — Core
  Tracker, Coverage Engine & LLM Claim Packet**:
  - Manual item CRUD (`/api/items`, `/api/items/:id`) and coverage layer calculation engine
    (return window + holiday extension, manufacturer warranty, 3rd-party plan concurrent/stacked,
    auto-stacked credit card extended warranty).
  - Home Action Queue, Vault search/filters, Item Detail with visual Coverage Timeline and
    Claim-Readiness indicator.
  - 1-click Copy LLM Claim Packet per coverage layer and Keep / Snooze / Return status actions.

## Layout

- `SPEC.md`: product specification, data model, architecture, and phased roadmap.
- `AGENTS.md`: project state, handoff, and rules.
- `CLAUDE.md`: single-line pointer `@AGENTS.md`.
- `wrangler.toml`: Cloudflare Pages + D1 (`DB`) + R2 (`VAULT`) bindings.
- `migrations/0001_initial.sql`: D1 SQLite schema for presets, items, attachments, coverage layers,
  and alert log.
- `shared/schemas.ts`, `shared/starterPresets.ts`: Shared Zod schemas, types, and generic starter
  retailer/plan presets.
- `functions/_lib/`: Shared Pages Functions env types, JSON/Zod HTTP helpers, and D1 row mappers.
- `functions/api/`: `health.ts`, `cards/`, `retailers/`, `plans/` CRUD endpoints.
- `src/`: React app (`App.tsx`, `api/client.ts`, `components/PaymentCardsTab.tsx`,
  `components/RetailersTab.tsx`, `components/PlansTab.tsx`, `components/BuildFooter.tsx`,
  `styles.css`).
- `tests/`: Vitest unit tests (`schemas.test.ts`, `api.test.ts`).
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
