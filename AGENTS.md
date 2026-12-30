# AGENTS.md

Warranty Tracker: a private web app for tracking online and in-person purchases, monitoring free
return windows, manufacturer warranties, 3rd-party protection plans, and credit card extended
warranties, and generating ready-to-paste LLM Claim Packets so claims can be initiated with zero
digging. Hosted on Cloudflare Pages + Pages Functions + D1 + R2 behind Cloudflare Access, with a
Cloudflare Cron Worker for proactive alerts.

Read `SPEC.md` and `C:\dev\dev-backup-scripts\AGENTS-global.md` before starting work.

## Status (as of 2026-12-30)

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
  owner on 2026-12-28 (commits `da24677`, `a4fba01`, `777d2cc`). Shipped dual-auth `/mcp` (static
  bearer + OAuth 2.1 PKCE S256/DCR/refresh rotation/reuse revocation/least-privilege scopes), 3-app
  Access layout, and Email-Forwarding Capture Inbox (`warranty-tracker-inbox` + Needs Review UI).
  - **Instant OAuth revocation** (without affecting the static bearer token): run
    `DELETE FROM oauth_refresh_tokens; DELETE FROM oauth_codes;` against D1 `warranty-tracker-db`
    and/or rotate `OAUTH_SIGNING_SECRET` in Cloudflare Pages secrets.
- **UI Polish Pass (2026-12-28)**: **Signed off** by owner on 2026-12-28 (implementation commit
  `0578251`).
  - Shipped Light/Dark theme toggle (`localStorage` + pre-paint init), refined design system
    (`styles.css`), custom SVG icon set (`Icons.tsx`), color-coded status pills, skeleton loader,
    toast notifications (`ToastContainer.tsx`), styled confirmation modals (`ConfirmModal.tsx`),
    `Escape`/backdrop-click modal dismissal, URL hash routing for browser Back/Forward, topbar
    `Capture` CTA, interactive KPI stat cards + all-clear strip in Home, Sort + Tracked Value +
    collapsible filters in Vault, edge-safe `Today` marker + legend in Coverage Timeline,
    drag-and-drop + `Ctrl+V` screenshot paste in AI Capture, drag-and-drop + image thumbnails in
    Evidence Vault, and responsive mobile/iPad header layout.
  - Verified with `npm run typecheck`, `npm test`, `npm run build`, built-in headless
    Chromium preview check, and owner sign-off.
- **Automatic Worker deploys (2026-12-30)**: pushes to `master` now deploy both standalone Workers,
  migrations first. See "Deploying".
- **Capture Inbox Confirmation Replies (Issue #1, 2026-12-30)**: Merged as `8b019e0`. The
  confirmation email is **not verified** until the owner forwards a real order email.
  - Added `[[send_email]]` binding `EMAIL` to `workers/inbox/wrangler.toml`, reply email rendering
    (`workers/inbox/src/replyEmail.ts`), D1 reply-sent and dedupe tracking
    (`migrations/0003_inbox_reply_tracking.sql`), allowlist-gated confirmation replies (success
    summary with item name, estimated coverage/warranty end date when extracted, and `/#inbox`
    link; or Needs Review notice on extraction/parse failure), non-fatal error handling including
    `E_RECIPIENT_PLAN_RESTRICTED` logging, and redelivery duplicate-reply prevention.
- Test count: **48** (`tests/schemas.test.ts`: 6, `tests/api.test.ts`: 6,
  `tests/coverageEngine.test.ts`: 6, `tests/claimPacket.test.ts`: 3, `tests/phase2.test.ts`: 6,
  `tests/phase3.test.ts`: 6, `tests/phase4.test.ts`: 4, `tests/inboxReply.test.ts`: 6,
  `tests/deployWorker.test.ts`: 5) — all passing.

## Where work picks up next

- Forward a real order confirmation email and check that the confirmation reply arrives. It needs
  `ALERT_FROM_EMAIL` and `APP_BASE_URL` on `warranty-tracker-inbox`, with the same values as on
  `warranty-tracker-alerts`. If no reply comes, look in the Worker's logs for
  `inbox_reply_skipped_missing_from` or `inbox_reply_plan_restricted`.

## Deploying

**A push to `master` is the whole deploy.** Never list a deploy or migration command as a step for
the owner to run.

| Deployable | Deployed by | Command it runs |
|---|---|---|
| Pages app (`warranty-tracker`) | Pages git integration | `npm run build` |
| `warranty-tracker-inbox` | Workers Builds | `npm run inbox:release` |
| `warranty-tracker-alerts` | Workers Builds | `npm run alerts:release` |

- Both `:release` commands run `scripts/deploy-worker.mjs`: apply remote D1 migrations, then deploy.
  If the migration fails twice, nothing is deployed and the build is red.
- Both Workers build on every push (no path filter), so a change in `shared/` cannot be missed.
- **Pages does not wait for migrations.** It builds beside the Workers, so new Pages code can be live
  shortly before its migration. Ship a migration that Pages code needs in an earlier push than the
  code, and keep migrations additive.
- Build settings live in Cloudflare (Worker -> Settings -> Builds), not in this repo. The build token
  needs D1 Edit, which the token Cloudflare creates by default does not have.
- Secrets are one-time setup and survive deploys. Inbox: `GEMINI_API_KEY`, `INBOX_ALLOWED_SENDERS`,
  `ALERT_FROM_EMAIL`, `ALERT_TO_EMAIL` (declared but not read by the code), `APP_BASE_URL`.
  Alerts: `ALERT_FROM_EMAIL`, `ALERT_TO_EMAIL`, `APP_BASE_URL`.
- To check a deploy: Worker -> Deployments, or the build log, which shows the migration step.

## Layout

- `SPEC.md`: product specification, data model, architecture, and phased roadmap.
- `AGENTS.md`: project state, handoff, and rules.
- `CLAUDE.md`: single-line pointer `@AGENTS.md`.
- `wrangler.toml`: Cloudflare Pages + D1 (`DB`) + R2 (`VAULT`) bindings.
- `migrations/0001_initial.sql`, `migrations/0002_phase4.sql`,
  `migrations/0003_inbox_reply_tracking.sql`: D1 SQLite schema for presets, items, attachments,
  coverage layers, alert log, OAuth 2.1 tables, and inbox capture drafts with reply-sent tracking.
- `shared/schemas.ts`, `shared/starterPresets.ts`, `shared/coverageEngine.ts`,
  `shared/claimReadiness.ts`, `shared/claimPacket.ts`, `shared/alertEngine.ts`,
  `shared/purchaseExtraction.ts`, `shared/mimeParser.ts`: Shared Zod schemas, starter presets,
  coverage calculation engine, readiness checks, Markdown LLM Claim Packet generator, DST-safe alert
  evaluation + email renderer, shared Gemini extractor, and pure-TS MIME email parser.
- `workers/alerts/`: Standalone Cloudflare Cron Worker (`wrangler.toml`, `src/index.ts`) bound to
  D1 (`DB`) and Cloudflare Email Sending (`EMAIL`), running daily at 8:00 AM `America/Chicago`.
- `workers/inbox/`: Standalone Cloudflare Email Routing Worker (`wrangler.toml`, `src/index.ts`,
  `src/replyEmail.ts`) bound to D1 (`DB`), R2 (`VAULT`), and Cloudflare Email Sending (`EMAIL`)
  for private order-email capture into `inbox_drafts` and confirmation replies.
- `functions/_lib/`: Shared Pages Functions env types, JSON/Zod HTTP helpers, D1 row mappers,
  dual-auth OAuth 2.1/bearer module (`mcpAuth.ts`), and MCP JSON-RPC 2.0 server (`mcpServer.ts`).
- `functions/.well-known/`, `functions/oauth/`, `functions/mcp.ts`: OAuth 2.1 discovery, DCR,
  consent, token, and Streamable HTTP MCP endpoints.
- `functions/api/`: `health.ts`, `extract.ts`, `alerts/index.ts`, `backup/export.ts`,
  `backup/restore.ts`, `inbox/` (`index.ts`, `[id].ts`, `[id]/approve.ts`,
  `[id]/attachments/[index].ts`), `cards/`, `retailers/`, `plans/`, and `items/`.
- `scripts/deploy-worker.mjs`: migrations-then-deploy step that Workers Builds runs for each Worker.
- `scripts/mint-mcp-token.mjs`: Local static MCP bearer token generator (clipboard delivery via
  `clip.exe`, PBKDF2-SHA256 hash output).
- `src/`: React app (`App.tsx`, `api/client.ts`, `components/HomeActionQueue.tsx`,
  `components/VaultView.tsx`, `components/InboxReviewView.tsx`, `components/AiCaptureView.tsx`,
  `components/ItemForm.tsx`, `components/ItemDetail.tsx`, `components/EvidenceVault.tsx`,
  `components/CoverageTimeline.tsx`, `components/ClaimPacketModal.tsx`,
  `components/ConfirmModal.tsx`, `components/ToastContainer.tsx`, `components/Icons.tsx`,
  `components/uiHelpers.ts`, `components/PaymentCardsTab.tsx`, `components/RetailersTab.tsx`,
  `components/PlansTab.tsx`, `components/AlertsAndBackupTab.tsx`, `components/BuildFooter.tsx`,
  `styles.css`).
- `tests/`: Vitest unit tests (`schemas.test.ts`, `api.test.ts`, `coverageEngine.test.ts`,
  `claimPacket.test.ts`, `phase2.test.ts`, `phase3.test.ts`, `phase4.test.ts`,
  `inboxReply.test.ts`, `deployWorker.test.ts`).
- `public/`: `_headers`, `manifest.webmanifest`, `favicon.svg`.

## Rules (do not regress)

- Never store full payment card numbers (PAN); store only card nickname, issuer, network, and last
  4 digits (`^\d{4}$`, enforced in both Zod and D1 CHECK constraint).
- Public-repo safety: never commit personal names, emails, real receipts, serial numbers, custom
  domain hostnames, or secrets. Use invented/generic fixtures in tests.
- Every deployed build must display the non-printing footer `Build <7-char sha>`.
- Never leave the live app or API routes unauthenticated internet-reachable; verify 302 to
  Cloudflare Access on `/` and `/api/*` before calling any deploy done.
- Never make a deploy depend on someone running a command; see "Deploying".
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
- 2026-12-28: Shipped UI Polish Pass (light/dark theme toggle, refined design system, SVG icons,
  status pill styles, skeleton loader, toasts, styled confirm modals, URL hash routing, Vault
  sort/value summary/collapsible filters, Coverage Timeline legend + edge-safe Today tag, AI
  Capture drag-and-drop + `Ctrl+V` screenshot paste, Evidence Vault drag-and-drop + image
  thumbnails, and responsive mobile/iPad header fix).
- 2026-12-30: Implemented Capture Inbox confirmation reply emails (`workers/inbox` `EMAIL` binding,
  `migrations/0003_inbox_reply_tracking.sql`, D1 reply-sent dedupe, allowlist enforcement,
  `E_RECIPIENT_PLAN_RESTRICTED` handling, and 6 new unit tests).
