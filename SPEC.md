# Warranty Tracker — Specification

Created: 2026-12-28

## 1. Purpose & Core Loop

A private web application for tracking purchased items (online and in-person), monitoring every
return and warranty deadline across layered coverage sources, and generating a complete,
self-contained **LLM Claim Packet** so the owner can paste one block into an LLM and immediately
initiate a return or warranty claim with zero digging.

### Design Principles
1. **15-second capture**: Adding an item from an order confirmation email, PDF invoice, screenshot,
   or phone/iPad photo of a paper receipt must require minimal typing.
2. **Layered coverage, not a single date**: Every item tracks its full coverage stack — merchant
   return window, credit card return/purchase protection, manufacturer warranty, 3rd-party
   protection plans (e.g., Asurion, AppleCare+, Allstate/SquareTrade), and auto-stacked credit card
   extended warranties (e.g., Amex Extended Warranty).
3. **Zero-digging claim handoff**: Every alert and every item view produces a tailored Markdown
   **LLM Claim Packet** (copy-to-clipboard) plus an optional **Claim Bundle (.zip)** with the
   supporting receipt, serial sticker photo, warranty terms PDF, and statement excerpt.
4. **Honest degradation**: Surface missing required evidence (e.g., missing serial number or
   receipt) proactively via a Claim-Readiness indicator so gaps are fixed before a claim is needed.
5. **Cloud-hosted, zero PC dependency**: Hosted on Cloudflare Pages + Pages Functions + D1 + R2 +
   Cloudflare Access (One-time PIN), with a Cloudflare Worker Cron Trigger for scheduled alerts.

---

## 2. Data Model

### 2.1 Payment Card Profiles (Reusable)
Stored once, referenced by items. **Never store full card numbers (PAN)** — only nickname, issuer,
and last 4 digits.
- `id`, `nickname` (e.g., "Amex Blue Cash Preferred"), `issuer`, `network`, `last4`
- `extendedWarranty`: `{ enabled, extraYears, maxOriginalYears, maxPerClaimUsd, stacksAfterThirdParty, portalUrl, phone, requiredDocs[], termsSummary, termsAssetId? }`
- `returnProtection`: `{ enabled, days, maxPerItemUsd, maxPerYearUsd, portalUrl, phone, termsSummary }`
- `purchaseProtection`: `{ enabled, days, maxPerItemUsd, portalUrl, phone, termsSummary }`

### 2.2 Retailer Presets (Reusable)
- `id`, `name` (e.g., Amazon, Best Buy, Costco, Target, Apple, Home Depot)
- `defaultReturnDays`, `returnAnchor` (`delivery` | `purchase`), `freeReturn` (boolean),
  `restockingFeeNote`, `returnPortalUrl`, `supportPhone`
- `holidayWindow`: optional `{ startMonthDay, endMonthDay, extendedUntilMonthDay }`

### 2.3 3rd-Party Plan Templates (Reusable)
- `id`, `provider` (e.g., Asurion, AppleCare+, Allstate/SquareTrade, Geek Squad)
- `defaultDurationMonths`, `stackMode` (`concurrent` | `stacked_after_mfg`), `defaultDeductibleUsd`,
  `claimPortalUrl`, `supportPhone`, `requiredDocs[]`

### 2.4 Purchased Item
- **Identity**: `id`, `name`, `brand`, `model`, `serialNumber`, `category`, `notes`
- **Purchase**: `channel` (`online` | `in_person`), `merchantName`, `retailerPresetId?`,
  `orderNumber`, `purchaseDate` (`YYYY-MM-DD`), `deliveryDate?` (`YYYY-MM-DD`), `subtotalUsd`,
  `taxUsd`, `totalUsd`, `currency` (default `USD`), `paymentCardId?`, `orderUrl?`
- **Lifecycle**: `status` (`active` | `return_dismissed` | `return_pending_refund` | `claim_open` |
  `returned` | `replaced` | `archived`), `refundExpectedUsd?`, `refundConfirmedDate?`
- **Attachments (R2)**: list of `{ id, kind: 'receipt' | 'serial_photo' | 'item_photo' | 'warranty_terms' | 'card_statement' | 'claim_doc', filename, mimeType, sizeBytes, r2Key, uploadedAt }`
- **Active Claim / Return Tracking** *(when `return_pending_refund` or `claim_open`)*:
  `layerId`, `claimNumber`, `rmaNumber`, `carrierTracking`, `openedDate`, `notes`

### 2.5 Coverage Layers (per Item)
Each item has 1..N coverage layers, either auto-computed from presets or manually added/overridden:
- `id`, `itemId`, `kind`:
  - `merchant_return`
  - `card_return_protection`
  - `card_purchase_protection`
  - `manufacturer_warranty`
  - `third_party_warranty`
  - `card_extended_warranty`
- `providerName`, `policyNumber?`, `startDate`, `endDate`, `freeReturn?`, `deductibleUsd?`,
  `coverageCapUsd?`, `portalUrl?`, `phone?`, `termsSummary?`, `requiredDocs[]`
- `alertsMuted` (boolean), `snoozedUntil?` (`YYYY-MM-DD`)

### 2.6 Alert Log
- `id`, `itemId`, `layerId`, `triggerType` (`return_7d`, `return_2d`, `return_0d`, `warranty_30d`,
  `warranty_7d`, `refund_watchdog_10d`), `channel` (`email` | `push`), `sentAt`, `dedupeKey`

---

## 3. Core Features

### 3.1 Capture Flows
- **Online**: Paste order confirmation email text, upload PDF invoice, or paste/upload screenshot.
  Server-side Gemini extraction parses merchant, line items, prices, dates, order #, and card last-4
  into strict Zod-validated JSON for 1-click confirmation. Multi-item orders allow selecting which
  items to create as separate tracked records sharing the same receipt and order #.
- **In-Person**: Mobile/iPad camera upload for paper receipt (OCR pre-fills store, date, items,
  totals, card last-4) + optional snap of the box/device serial sticker (OCR pre-fills model &
  serial # and saves photo to R2).
- **Manual**: Fast form with instant preset auto-fill when picking a retailer or payment card.

### 3.2 Coverage Timeline & Claim-Readiness
- Visual horizontal timeline bar on each item showing `Return` → `Manufacturer` → `3rd-Party` →
  `Card Extended` with a `Today` marker and days-remaining badges.
- Automatic Claim-Readiness check per layer comparing attached documents & fields (receipt, serial
  #, warranty terms, card statement) against that layer's `requiredDocs[]`.

### 3.3 One-Click LLM Claim Packet & Claim Bundle
- **Copy LLM Claim Packet** (per coverage layer): Copies a structured Markdown prompt containing:
  1. Tailored goal & instructions for the LLM (draft claim message, map portal fields, flag gaps).
  2. Complete item & proof-of-purchase metadata (brand, model, serial #, order #, dates, amounts,
     card nickname + last 4).
  3. Active coverage layer details (provider, policy #, dates, days remaining, deductible/cap,
     portal URL, phone, benefit terms).
  4. Supporting document inventory (checked off if in vault, flagged as `MISSING` if not).
- **Download Claim Bundle (.zip)**: Packages `claim-packet.md` + all attached R2 files for that
  item so the user can drag-and-drop everything into an LLM or claims portal at once.

### 3.4 Proactive Alerts
- Daily scheduled Cloudflare Worker Cron Trigger (default 8:00 AM `America/Chicago`).
- Default lead times (editable):
  - Free Return Window: `7d`, `2d`, `0d` before end date.
  - Manufacturer Warranty: `30d`, `7d` before end date.
  - 3rd-Party & Credit Card Extended Warranty: `30d`, `7d` before end date.
  - Refund Watchdog: `10d` after marking `return_pending_refund` without confirmation.
- Every alert email includes the **ready-to-paste LLM Claim Packet** directly in the body plus deep
  links to `Keep It (Dismiss Return)`, `Snooze`, or `Open Item`.
- Optional Web Push / ntfy / Pushover and private `.ics` calendar feed.

---

## 4. Architecture & Hosting

- **Frontend**: React + Vite + TypeScript PWA deployed on **Cloudflare Pages** (Edge desktop +
  iPad/mobile Safari).
- **API**: Cloudflare Pages Functions (`functions/api/`), sharing model/schema code with the
  frontend.
- **Database**: Cloudflare **D1** (SQLite) with versioned migrations in `migrations/`.
- **Object Storage**: Cloudflare **R2** for receipts, serial photos, warranty PDFs, and statements.
- **Scheduled Alerts**: Standalone Cloudflare Worker (`workers/alerts/`) with a Cron Trigger bound
  to the same D1 database.
- **AI Extraction**: Server-side Gemini call via Pages Function (API key stored as Cloudflare
  secret; strict Zod validation; user-triggered only).
- **Security**: Behind **Cloudflare Access** (Self-hosted, One-time PIN, owner-only policy, zero
  bypasses). Build footer `Build <7-char sha>` on every deploy.

---

## 5. Phased Implementation Plan

### Phase 0 — Foundation & Hosting
- Scaffold React + Vite + TypeScript + Vitest app, D1 schema & initial migration, R2 binding,
  Cloudflare Pages deployment behind Cloudflare Access, health endpoint, and `Build <sha>` footer.
- Manage reusable **Payment Card Profiles**, **Retailer Presets**, and **3rd-Party Plan Templates**.
- **Done when**: Live site loads behind Access (unauthenticated `/` and `/api/*` return 302 to
  Access), presets CRUD persists in D1, unit tests and build pass, verified by owner in Edge.

### Phase 1 — Core Tracker, Coverage Engine & LLM Claim Packet
- Manual item CRUD, automatic coverage layer calculation (return, manufacturer, 3rd-party,
  auto-stacked credit card extended warranty, holiday return windows).
- Home **Action Queue** (Expiring ≤ 7d, Next 30d, Awaiting Refund, Missing Info), Vault search &
  filters, Item Detail with visual **Coverage Timeline** and **Claim-Readiness** indicator.
- **1-click Copy LLM Claim Packet** tailored per coverage layer, plus Keep / Snooze / Return
  status actions.
- **Done when**: Owner can add online & in-person items, see accurate stacked coverage timelines,
  copy a complete LLM Claim Packet for return, manufacturer, 3rd-party, and card extended layers,
  and all automated tests pass.

### Phase 2 — AI Capture, Evidence Vault & Claim Bundles
- R2 attachment upload/preview/delete (receipts, serial photos, warranty terms, card statements).
- Server-side Gemini extraction for pasted order emails, PDF invoices, receipt photos, and serial
  number sticker photos; multi-item order splitting.
- **Download Claim Bundle (.zip)** packaging `claim-packet.md` + attached vault files.
- **Done when**: Owner tests real online email/PDF capture and real in-person receipt + serial
  photo capture on Edge and iPad/mobile, verifies R2 storage and `.zip` Claim Bundle download.

### Phase 3 — Proactive Alert Worker & Claim Tracking
- Cloudflare Cron Worker evaluating upcoming deadlines in `America/Chicago`, deduplicated via
  `alert_log`, sending email alerts with embedded LLM Claim Packets (plus optional push / `.ics`).
- Active Claim / Return tracking fields (RMA #, claim #, carrier tracking, refund watchdog).
- Full JSON + attachments backup/export and restore.
- **Done when**: Owner receives a real scheduled alert email with a ready-to-paste Claim Packet,
  verifies Keep/Snooze/Refund-Watchdog transitions, and confirms zero duplicate sends.

### Phase 4 — Power-User Extensions (Optional / On Approval)
- Private email-forwarding capture inbox (Cloudflare Email Routing → Worker → Needs Review queue).
- Dual-auth MCP server (static bearer token + OAuth 2.1) so LLMs can query items and pull Claim
  Packets directly without copy-paste.

---

## Approved Decisions

- **2026-12-28**: Initial specification and phased roadmap (Phases 0–4) approved by owner.
- **2026-12-28**: Phase 3 alert delivery channel is **Email** (no push channel required for initial build).
- **2026-12-28**: Phase 3 alert email provider is **Cloudflare Email Sending** (`send_email` Worker binding); dual-auth `/mcp` (OAuth 2.1 + static bearer token) remains in **Phase 4**.
- **2026-12-28**: Phase 4 scope approved: **both** dual-auth `/mcp` (with `warranty:read` and opt-in `warranty:write` tools) and the private **Email-Forwarding Capture Inbox** (Cloudflare Email Routing → `warranty-tracker-inbox` Worker → Needs Review queue).
