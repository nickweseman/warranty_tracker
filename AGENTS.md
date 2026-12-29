# AGENTS.md

Warranty Tracker: a private web app for tracking online and in-person purchases, monitoring free
return windows, manufacturer warranties, 3rd-party protection plans, and credit card extended
warranties, and generating ready-to-paste LLM Claim Packets so claims can be initiated with zero
digging. Hosted on Cloudflare Pages + Pages Functions + D1 + R2 behind Cloudflare Access, with a
Cloudflare Cron Worker for proactive alerts.

Read `SPEC.md` and `C:\dev\dev-backup-scripts\AGENTS-global.md` before starting work.

## Status (as of 2026-12-28)

- Project initialized with day-one repository files and initial `SPEC.md`.
- No application code written yet.
- Test count: 0 (no test suite scaffolded yet).

## Where work picks up next

- Awaiting owner review and sign-off on `SPEC.md` (confirming alert channels, Phase 0 scope, and
  whether Phase 4 extensions stay in the roadmap).
- Once approved, begin **Phase 0 — Foundation & Hosting** (Vite + React + TypeScript + Vitest
  scaffold, D1/R2 setup, Cloudflare Pages + Access deploy, and Card/Retailer/Plan preset CRUD).

## Layout

- `SPEC.md`: product specification, data model, architecture, and phased roadmap.
- `AGENTS.md`: project state, handoff, and rules.
- `CLAUDE.md`: single-line pointer `@AGENTS.md`.
- `.gitattributes`, `.gitignore`: day-one repo hygiene.

## Rules (do not regress)

- Never store full payment card numbers (PAN); store only card nickname, issuer, network, and last
  4 digits.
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
- Timezone: `America/Chicago`.

## Decided: do not raise again

*(None yet.)*

## History

- 2026-12-28: Initialized standalone repository at `C:\dev\warranty_tracker` with day-one files and
  initial `SPEC.md`.
