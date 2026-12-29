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
  (implementation commits `148485b`, `af34dd0`). Shipped R2 Evidence Vault API/UI, server-side
  Gemini extraction (`purchase` + `serial` OCR, multi-item splitting), and `.zip` Claim Bundles;
  owner verified live `D1: ok · R2: ok · Gemini AI: ok · Build af34dd0` behind Cloudflare Access.
- **Phase 3 — Proactive Alert Worker & Claim Tracking**: **Signed off** by owner on 2026-12-28
  (commit `eeed29a`). Shipped DST-safe Cron Alert Worker (`warranty-tracker-alerts`), Cloudflare
  Email Sending subdomain, Active Claim / Return tracking UI, Refund Watchdog, `GET /api/alerts`,
  and `.zip` D1+R2 Backup/Restore.
- **Phase 4 — Power-User Extensions (Dual-Auth MCP & Email Capture Inbox)**: **Signed off** by
  owner on 2026-12-28 (implementation commits `da24677`, `a4fba01`).
  - Shipped:
    1. **Dual-auth `/mcp` endpoint**: static bearer token (salted PBKDF2-SHA256 hash in
       `MCP_BEARER_TOKEN_HASH`, constant-time verification, `npm run mcp:mint-token` clipboard
       delivery via `clip.exe`) + OAuth 2.1 (Authorization Code with PKCE `S256` required,
       RFC 9728 `/.well-known/oauth-protected-resource` + `/.well-known/oauth-protected-resource/mcp`,
       RFC 8414 `/.well-known/oauth-authorization-server` using `APP_BASE_URL`, rate-limited/capped
       DCR `POST /oauth/register` + optional static client fallback, HMAC parameter-bound + Origin
       CSRF-protected consent screen at `/oauth/authorize` behind whole-host Access PIN,
       least-privilege `warranty:read` / opt-in `warranty:write` scopes enforced server-side, `aud`
       audience binding, rotating refresh tokens with reuse-detection family revocation, and 3-app
       Cloudflare Access layout provisioned on the custom domain).
    2. **MCP tools**: `list_items`, `get_item`, `get_claim_packet`, `get_action_queue`,
       `list_presets` (`warranty:read`); `create_item`, `perform_item_action` (`warranty:write`).
    3. **Private Email-Forwarding Capture Inbox**: pure-TS MIME parser (`shared/mimeParser.ts`),
       shared Gemini purchase extractor (`shared/purchaseExtraction.ts`), standalone Cloudflare
       Email Worker (`workers/inbox/`, deployed as `warranty-tracker-inbox` with `workers.dev`
       disabled, observability logs & traces, D1/R2/`GEMINI_API_KEY`/`INBOX_ALLOWED_SENDERS`
       bindings, and Cloudflare Email Routing rule enabled for a private capture address), D1
       `inbox_drafts` table (`migrations/0002_phase4.sql`, applied to remote D1), Pages Functions
       `/api/inbox` (list, approve, discard, attachment preview), and **Inbox** Needs Review tab in
       the web UI.
  - **Instant OAuth revocation** (without affecting the static bearer token): run
    `DELETE FROM oauth_refresh_tokens; DELETE FROM oauth_codes;` against D1 `warranty-tracker-db`
    and/or rotate `OAUTH_SIGNING_SECRET` in Cloudflare Pages secrets.
  - Verification: `npm run typecheck`, `npm test` (37/37), `npm run build`,
    `npm run cf:build:functions` (routes inspected, zero root catch-all), `npm run alerts:dry-run`,
    `npm run inbox:dry-run`, and live external Access/OAuth/MCP checks (`/` + `/api/health` +
    `/oauth/authorize` → 302 to Access; `/.well-known/oauth-*` → 200 JSON; `/oauth/token` +
    `/oauth/register` direct; unauthenticated `/mcp` → 401 with `resource_metadata`) all passed.
    Owner verified both static bearer token and OAuth 2.1 MCP client connection on `Build a4fba01`.
    `warranty-tracker-inbox` Worker & Email Routing rule are live with `GEMINI_API_KEY` configured
    (live forwarded-email end-to-end test ready whenever owner forwards first order email).
- Test count: **37** (`tests/schemas.test.ts`: 6, `tests/api.test.ts`: 6,
  `tests/coverageEngine.test.ts`: 6, `tests/claimPacket.test.ts`: 3, `tests/phase2.test.ts`: 6,
  `tests/phase3.test.ts`: 6, `tests/phase4.test.ts`: 4) — all passing.

## Where work picks up next

- All planned phases (**Phases 0–4**) in `SPEC.md` are implemented, deployed, and signed off.
- Ready for a fresh session for any follow-up enhancements, real-world usage tweaks, or new specs.
- Minor optional follow-up: forward a real order confirmation email to the private capture address
  to confirm end-to-end `warranty-tracker-inbox` → **Inbox** Needs Review → Vault approval.

## Layout

- `SPEC.md`: product specification, data model, architecture, and phased roadmap.
- `AGENTS.md`: project state, handoff, and rules.
- `CLAUDE.md`: single-line pointer `@AGENTS.md`.
- `wrangler.toml`: Cloudflare Pages + D1 (`DB`) + R2 (`VAULT`) bindings.
- `migrations/0001_initial.sql`, `migrations/0002_phase4.sql`: D1 SQLite schema for presets, items,
  attachments, coverage layers, alert log, OAuth 2.1 tables, and inbox capture drafts.
- `shared/schemas.ts`, `shared/starterPresets.ts`, `shared/coverageEngine.ts`,
  `shared/claimReadiness.ts`, `shared/claimPacket.ts`, `shared/alertEngine.ts`,
  `shared/purchaseExtraction.ts`, `shared/mimeParser.ts`: Shared Zod schemas, starter presets,
  coverage calculation engine, readiness checks, Markdown LLM Claim Packet generator, DST-safe alert
  evaluation + email renderer, shared Gemini extractor, and pure-TS MIME email parser.
- `workers/alerts/`: Standalone Cloudflare Cron Worker (`wrangler.toml`, `src/index.ts`) bound to
  D1 (`DB`) and Cloudflare Email Sending (`EMAIL`), running daily at 8:00 AM `America/Chicago`.
- `workers/inbox/`: Standalone Cloudflare Email Routing Worker (`wrangler.toml`, `src/index.ts`)
  bound to D1 (`DB`) and R2 (`VAULT`) for private order-email capture into `inbox_drafts`.
- `functions/_lib/`: Shared Pages Functions env types, JSON/Zod HTTP helpers, D1 row mappers,
  dual-auth OAuth 2.1/bearer module (`mcpAuth.ts`), and MCP JSON-RPC 2.0 server (`mcpServer.ts`).
- `functions/.well-known/`, `functions/oauth/`, `functions/mcp.ts`: OAuth 2.1 discovery, DCR,
  consent, token, and Streamable HTTP MCP endpoints.
- `functions/api/`: `health.ts`, `extract.ts`, `alerts/index.ts`, `backup/export.ts`,
  `backup/restore.ts`, `inbox/` (`index.ts`, `[id].ts`, `[id]/approve.ts`,
  `[id]/attachments/[index].ts`), `cards/`, `retailers/`, `plans/`, and `items/`.
- `scripts/mint-mcp-token.mjs`: Local static MCP bearer token generator (clipboard delivery via
  `clip.exe`, PBKDF2-SHA256 hash output).
- `src/`: React app (`App.tsx`, `api/client.ts`, `components/HomeActionQueue.tsx`,
  `components/VaultView.tsx`, `components/InboxReviewView.tsx`, `components/AiCaptureView.tsx`,
  `components/ItemForm.tsx`, `components/ItemDetail.tsx`, `components/EvidenceVault.tsx`,
  `components/CoverageTimeline.tsx`, `components/ClaimPacketModal.tsx`,
  `components/PaymentCardsTab.tsx`, `components/RetailersTab.tsx`, `components/PlansTab.tsx`,
  `components/AlertsAndBackupTab.tsx`, `components/BuildFooter.tsx`, `styles.css`).
- `tests/`: Vitest unit tests (`schemas.test.ts`, `api.test.ts`, `coverageEngine.test.ts`,
  `claimPacket.test.ts`, `phase2.test.ts`, `phase3.test.ts`, `phase4.test.ts`).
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
- 2026-12-28: Completed and signed off Phase 3 (DST-safe Cron Alert Worker `warranty-tracker-alerts`
  deployed with Cloudflare Email Sending subdomain & verified owner recipient, Active Claim / Return
  tracking UI & deep-link confirmations, Refund Watchdog surfacing, `GET /api/alerts`, and full
  `.zip` D1+R2 Backup/Restore; 33/33 unit tests passing; owner verified live test alert email and
  `Build eeed29a` in Edge behind Cloudflare Access).
- 2026-12-28: Completed and signed off Phase 4 (dual-auth `/mcp` with static bearer token +
  OAuth 2.1 PKCE S256/DCR/refresh rotation/reuse family revocation/least-privilege scopes, 3-app
  Cloudflare Access layout on the custom domain, HMAC parameter-bound CSRF + CSP redirect fix,
  and deployed private Email-Forwarding Capture Inbox Worker `warranty-tracker-inbox` + Email
  Routing rule + Needs Review UI; 37/37 unit tests passing; owner verified bearer and OAuth MCP).
