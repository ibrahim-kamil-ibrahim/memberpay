# MembaPay

Administrator-controlled member management, payment scheduling, penalty calculation, SMS reminder, and financial reporting platform. Designed for single-admin operation — members do not log in.

## Table of Contents

1. [Overview](#overview)
2. [How It Works](#how-it-works)
3. [Admin Guide — How to Use](#admin-guide--how-to-use)
4. [Technical Stack](#technical-stack)
5. [Project Structure](#project-structure)
6. [Core Features](#core-features)
7. [SMS System](#sms-system)
8. [Penalty Rules](#penalty-rules)
9. [Database Schema](#database-schema-key-tables)
10. [API Endpoints](#api-endpoints)
11. [Environment Variables](#environment-variables-from-envexample)
12. [Timezone](#timezone)
13. [Deployment](#deployment)
14. [Security Considerations](#security-considerations)
15. [Observability](#observability)
16. [Known Fixes Applied](#known-fixes-applied)
17. [License](#license)

## Overview

MembaPay lets a single administrator:

- Manage members (create/edit/search) with Ethiopian phone validation
- Schedule payments with ONE_TIME, DAILY, WEEKLY, MONTHLY, CUSTOM, and EXPLICIT_DATES recurrence
- Apply tiered penalty rules (NONE, FIXED_DAILY, PROGRESSIVE_DAILY, CUSTOM_RULE, FIXED_ONE_TIME)
- Send automatic SMS reminders via GeezSMS (due-today, advance reminder, overdue)
- Generate financial reports with PDF/Excel export

---

## How It Works

### The moving parts

```
Flutter app (admin only)  ── HTTPS JSON ──▶  Express API (TypeScript, /api/v1)
                                                │  JWT auth + Zod validation
                                                ├── PostgreSQL (Prisma)  ← source of truth
                                                └── in-process job queue (notification_jobs)
                                                      ├── SMS adapter: GeezSMS | console | httpApi
                                                      └── scheduled scans (see timetable below)
```

There is exactly **one admin account** (enforced by a database trigger). Members never sign in — they only appear as data and receive SMS.

### Request flow (every API call)

1. The app attaches `Authorization: Bearer <access token>` (15 min TTL).
2. `requireAuth` verifies the JWT signature, then loads the admin row from a **15-second cache** (`src/lib/adminCache.ts`): still exists? still active? `tokenVersion` matches — a password change or *logout all* bumps the version and instantly kills every outstanding token.
3. Zod validates the body/params → route → service → response shape `{ success, data }`.

### Session flow (mobile: "open fast, stay logged in")

1. **Login once** → access token, rotating refresh token (30 days) and the admin profile are stored in `flutter_secure_storage`.
2. **On every open** the app decodes `exp` from the stored token *locally*. If it is still valid the user enters **instantly with no network call**, while `/auth/me` refreshes the cached profile in the background.
3. **On a 401** the interceptor calls `/auth/refresh` and retries the request. Tokens are wiped **only** when the server explicitly answers 401/403 — timeouts, 5xx and network errors keep the session alive.
4. The user is asked to sign in again **only** when: the app is deleted/cleared, the session sat idle > 30 days, the password was changed/revoked, or **Logout** was pressed.

### Payment lifecycle (the core loop)

1. Admin creates a **member** (phone normalized to `251…`).
2. Admin creates a **payment schedule** for that member (amount + recurrence).
3. The nightly `GENERATE_OCCURRENCES` job materializes **schedule_occurrences** — concrete due dates.
4. Scans decide who to remind/charge: advance reminder → penalty → due-today → overdue SMS.
5. Admin records a **payment** against an occurrence (full, partial or advance) → receipt number issued, occurrence settles.
6. Occurrences still unpaid past their due date accrue **penalties** per rule (default: 10 ETB/day for days 1–5, 20 ETB/day from day 6).
7. Everything rolls up into **reports** (view, PDF, Excel).

### Daily automation timetable (`Africa/Addis_Ababa`)

| Local time | Job | What it does |
|-----------|-----|--------------|
| 00:05 | `DAILY_ROLLOVER` | rolls day-boundary state |
| 04:30 | `GENERATE_OCCURRENCES` | creates upcoming due dates from schedules |
| 06:00 | `DUE_REMINDER_SCAN` | "due in N days" SMS |
| 06:15 | `OVERDUE_PENALTY_SCAN` | applies per-day penalties to overdue occurrences |
| 07:00 | `DUE_TODAY_SCAN` | "due today" SMS |
| 09:00 | `OVERDUE_SMS_SCAN` | overdue SMS every N days (configurable) |
| hourly | `ensureScanJobs` | verifies the scans above still exist |
| every 3 s | queue tick | runs due jobs: `SEND_SMS`, `RETRY_FAILED_SMS`, … |

### Job queue

- Jobs live in the `notification_jobs` table; an in-process scheduler drains them every 3 seconds (default `QUEUE_BACKEND=postgres` — no Redis needed; Redis is optional and only required when `QUEUE_BACKEND=bullmq`).
- Every job carries an **idempotency key** (e.g. `auto:OVERDUE:<occId>:<date>`), so a retry can never send the same SMS twice.
- Stale jobs are reclaimed at boot; failed `SEND_SMS` jobs retry up to 3 times, then stay failed.

### SMS delivery pipeline

```
queueAutomaticSms() / manual send
   └─▶ sms_log row created FIRST (PENDING, unique idempotency key)
         └─▶ SEND_SMS job
               └─▶ adapter (geezsms | console | httpApi)
                     ├─▶ SENT       GeezSMS HTTP 200 + error:false
                     ├─▶ SIMULATED  console adapter — recorded, never delivered
                     └─▶ FAILED     retry ≤ 3, then give up loudly
```

### Rules that never bend

- **Money** is always BIGINT minor units (1/100 Birr) — `12550` = `125.50 Birr`, no floats anywhere.
- **Dates** are always resolved through `APP_TIMEZONE` (`Africa/Addis_Ababa`) via `src/lib/dates.ts`.
- **Phones** are always normalized to `/^251\d{9}$/` before storage or sending.

---

## Admin Guide — How to Use

### 0. First install (one time)

**Local development**

```powershell
cd backend
npm install
npx prisma migrate deploy
npm run seed
npm run setup-admin        # creates the first admin
npm run build
npm run dev                # API + worker on http://localhost:4000
```

`npm run setup-admin` creates `admin` / `Admin@12345!` unless you override `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `ADMIN_FULL_NAME`, `ADMIN_EMAIL`. **Change this password immediately** (Settings → Admin Profile).

**Production (Render)** — push to `main`, Render runs `migrate deploy` + seed automatically. Then create the first admin with the `SETUP_TOKEN` from the Render dashboard (Environment tab):

```bash
curl -X POST https://membapay-api.onrender.com/api/v1/auth/setup \
  -H "Content-Type: application/json" \
  -d '{"setupToken":"<SETUP_TOKEN>","username":"admin","password":"<4-10 chars>","fullName":"Your Name"}'
```

A database trigger guarantees a second admin can never be created.

**Build the app**: `cd mobile && flutter run` (or `flutter build apk` for a release APK).

### 1. Sign in — and staying signed in

- First open: enter username + password **once**.
- Optionally enable **Biometric App Lock** (Settings) — fingerprint/face on every open.
- After that the app opens straight to the dashboard on every launch (see [Session flow](#session-flow-mobile-open-fast-stay-logged-in)).

| Situation | Asked to sign in again? |
|-----------|------------------------|
| Normal open (any day) | **No** — instant auto-login |
| App deleted / cleared data | Yes |
| Idle for more than 30 days | Yes |
| Password changed (yours or via recovery) | Yes — all sessions revoked |
| Pressed **Logout** | Yes |

### 2. Dashboard (home)

- Financial totals: collected vs outstanding, member counts, due/overdue figures.
- **Quick actions**: Add Member · Record Payment · **SMS Center** · Reports.
- Shortcuts: Payment History · Penalty Management · Reports · Admin Profile.
- Monthly **payment calendar** widget → tap through to due dates and overdue items.
- Recent payments and recent SMS lists.

### 3. Members (bottom nav → Members)

- **List & search** by name, member number, or phone.
- **Add member** (`+`): full name, phone (`09…` or `+251…` — normalized automatically), preferred language (Afaan Oromoo / English), status. Dummy/placeholder numbers are rejected.
- **Member detail**: profile, payment summary (paid/outstanding), schedule list, payment history, penalties, and a **Send SMS** button.
- **Edit** the member, **Archive** it (archived members are skipped by every automatic SMS scan), **Restore**, or **Delete**.

### 4. Payment schedules (bottom nav → Payments → Schedules)

- **Create** a schedule for a member: amount (Birr), recurrence — `ONE_TIME`, `DAILY`, `WEEKLY`, `MONTHLY`, `CUSTOM`, `EXPLICIT_DATES` — plus start date/due day.
- The system generates concrete due dates nightly; you never type them by hand.
- **Pause** / **Resume** / **Cancel** a schedule at any time.
- On an occurrence: mark **not paid** (pushes it forward) or **extend** the due date.

### 5. Recording payments (Payments → Record Payment)

- Pick the member, enter the amount (full, partial, or **advance**), method (CASH…) and an optional note.
- **Allocation mode**: *Oldest first* (default — FIFO across open installments), *Select manually*
  (tick the exact installments to cover), or *Hold as credit* (nothing applied — the whole amount
  becomes member credit you can apply later).
- Choosing **Other** method lets you type your own method name plus an optional transaction reference.
- A **receipt number** is generated; money is stored in minor units so totals never drift.
- After saving, the app shows the **server-computed payment type** (FULL/PARTIAL/ADVANCE/OVERPAYMENT)
  and any credit created.
- **Payment History** — every payment with type/reversed badges, filters (type, method, active/reversed),
  a detail sheet showing how the money was allocated, and a **Reverse** action (reason required;
  restores installments and refunds only credit still available).
- **Member Detail → View Statement** — the member's running-balance ledger; the **Apply Credit**
  button there pushes the credit balance onto open charges in one transaction.

### 6. Penalties (Payments → Penalty Management)

- **Rules** (versioned — historical penalties keep their snapshot): `NONE`, `FIXED_DAILY`, `PROGRESSIVE_DAILY`, `CUSTOM_RULE`, `FIXED_ONE_TIME`.
- Default rule: **days 1–5 = 10 ETB/day, day 6+ = 20 ETB/day**.
- **＋ New Rule** (top-right, or tap any rule): full editor with per-method amounts, a **tier editor**
  for `CUSTOM_RULE`, and a **Preview** that dry-runs the rule against the next 7 overdue days.
- Lifecycle: **Activate/Deactivate** (confirm first), **Delete** — rules already in use are archived
  instead, and **Restore** brings an archived rule back *disabled*. Usage counts are shown on each rule.
- **Run scan** applies penalties now (the same thing the 06:15 job does nightly).
- Add a **manual** penalty, **waive** part of it, or **cancel** it. Every background penalty charge
  is written to the audit trail (`PENALTY_APPLIED`).

### 7. SMS Center (Dashboard → SMS Center)

- **Send bulk SMS**: toggle *all active members* or pick one member, type the message (max 1000 chars) → `Queued: N • Skipped: M` (skips archived members).
- **Templates** (toolbar button): the 7 message types × 2 languages (Afaan Oromoo + English) that power the automatic scans — edit wording, preview before saving.
- **SMS Logs**: every message with recipient, type, status and provider.
- Automatic reminders are sent by the scans in the timetable; money values already include the currency word (`10.00 Birr`), so never write "Birr" next to `{amount}` in a template.

### 8. Reports (Dashboard/Settings → Reports)

- Financial summary on screen, then export **PDF** or **Excel** (`GET /api/v1/reports/export/pdf|excel`).
- Totals count **kept cash only**: reversed payments and legacy credit rows are excluded; refunds,
  the credit-ledger breakdown (received/allocated/refunded) and a payment-type breakdown are shown separately.
- Per-member **statement export**: Member Detail → View Statement → PDF/Excel
  (`GET /api/v1/reports/statement/:memberId/export/pdf|excel`). Every export is audited (`REPORT_EXPORTED`).

### 9. Settings (bottom nav → Settings)

| Item | What it does |
|------|--------------|
| **Admin Profile** | name, email, change password (4–10 characters). Changing the password **revokes every session** — you must sign in again everywhere. |
| **Language** | Afaan Oromoo ⇄ English (app-wide) |
| **Biometric App Lock** | fingerprint/face unlock on app open |
| **SMS Provider Configuration** | provider, API endpoint, sender ID, API key |
| **Reports** | shortcut to the reports screen |
| **Logout** | ends the session on this device (server-side refresh token revoked) |

### 10. Suggested daily routine

1. Open the app → check the dashboard (collected / outstanding / due today).
2. Record yesterday's cash payments (Record Payment → receipt issued).
3. Glance at **Penalty Management** for new overdue penalties.
4. Once a week: review SMS Logs for `FAILED` rows and check `providerHealth` in `GET /api/v1/sms/stats`.
5. Once a month: export the PDF/Excel report for your records.

---

## Technical Stack

| Layer | Technologies |
|------|------------|
| **Mobile (Flutter)** | Flutter 3.x, Dart, `flutter_bloc`, `go_router`, `dio`, `get_it`, `local_auth`, `pdfkit` |
| **Backend (Node.js)** | Express.js, TypeScript, Prisma ORM, Zod validation, `jsonwebtoken`, `bcryptjs` |
| **Database** | PostgreSQL with CHECK constraints, UUID keys, triggers |
| **Infra** | Docker, Docker Compose, Render (hosting) |

## Project Structure

```
Member/
├── backend/                    # Node.js/TypeScript server
│   ├── src/                    # Source code
│   │   ├── app.ts             # Express app setup
│   │   ├── sms/               # SMS adapters (GeezSMS, Console, HttpApi)
│   │   ├── services/          # Business logic (smsService, penaltyService, etc.)
│   │   ├── routes/            # API routes (/api/v1/*)
│   │   ├── middleware/        # Auth, validation, error handling
│   │   ├── lib/               # Utilities (phone normalization, dates, money)
│   │   ├── config/            # Environment config
│   │   └── jobs/              # Background job handlers and scheduler
│   ├── prisma/                # Database schema & migrations
│   ├── dist/                  # Compiled JavaScript
│   └── .env.example           # Environment variables template
├── mobile/                    # Flutter frontend
├── docker-compose.yml         # Production deployment
├── render.yaml                # Render Blueprint deployment config
└── README.md                  # This file
```

## Core Features

### Single-Admin Enforcement
Database trigger ensures only one admin account can exist. API-level protection prevents multiple admin creation.

### Phone Number Normalization
Ethiopian numbers are normalized before storage and sending:
- Strips `+` prefix
- Converts leading `0` to `251`
- Final format must match `/^251\d{9}$/` (e.g., `251980030903`)
- Dummy/placeholder numbers are rejected

### Financial Precision
All money values are stored as BIGINT minor units (1/100 ETB). No floating-point arithmetic is used anywhere.
- Example: `12550` = `125.50 Birr`

## SMS System

### GeezSMS Adapter Contract
```
GET https://api.geezsms.com/api/v1/sms/send?token=<TOKEN>&phone=251980030903&msg=<message>&sender=OneCo&shortcode_id=1525
```

- **Method**: GET (not POST)
- **Parameters**: Query string, not JSON body
- **Success criterion**: HTTP 200 AND JSON body has `error: false`
- **Failure**: "GeezSMS Backend is running." (base host response) treated as failure
- **Phone**: Normalized to `/^251\d{9}$/` format
- **Token**: Must be a string, not numeric-only (rejects numeric IDs like `1273`)
- **Sender**: Must be `OneCo` (not `SOORA`)
- **Shortcode**: `1525`
- **Long messages**: Sent in ONE request — GeezSMS handles chunking server-side

### SMS Providers
| Provider | Purpose |
|---------|---------|
| `geezsms` | Primary production provider (real SMS delivery) |
| `console` | Fallback for development (logs only, no delivery) |
| `httpApi` | Custom HTTP API adapter |

If `SMS_PROVIDER` env var is set, it overrides the DB `sms_provider` setting. Console fallback always logs a loud warning with the reason.

### Automatic SMS Scans
Three daily scans run via the job queue:

| Job | When SMS sent | Schedule |
|-----|--------------|----------|
| `DUE_REMINDER_SCAN` | N days before due date | Daily at 06:00 |
| `DUE_TODAY_SCAN` | On due date | Daily at 07:00 |
| `OVERDUE_SMS_SCAN` | After due date (per interval) | Daily at 09:00 |

**Deduplication**: DUE_TODAY and OVERDUE are mutually exclusive per occurrence per calendar day. If an occurrence is due today, only DUE_TODAY_SCAN sends SMS.

**Retry cap**: Maximum 3 retries per SMS log. "SMS log not found" marks the job dead (no retry, not success).

**Idempotency**: Each SMS job has an `idempotencyKey` preventing duplicates.

### SMS Log Statuses
```
PENDING → QUEUED → SENT → DELIVERED
                  ↘ SIMULATED          (console adapter: recorded, never sent)
                  ↘ FAILED → (retry ≤ 3) → FAILED
         ↘ CANCELLED
```

| Status | Meaning |
|--------|---------|
| `PENDING` | Row created, not yet queued |
| `QUEUED` | Waiting on a `SEND_SMS` job |
| `SENT` | Accepted by a live provider (GeezSMS HTTP 200 + `error: false`) |
| `DELIVERED` | Carrier delivery receipt received |
| `SIMULATED` | Recorded by a non-delivering adapter (`console`) — **never** sent, `deliveredAt` stays null, excluded from the delivered rate |
| `FAILED` | Provider rejected it and the retry cap is exhausted |
| `CANCELLED` | Cancelled before sending |

All attempts are logged with:
- `status`: PENDING/QUEUED/SENT/DELIVERED/SIMULATED/FAILED/CANCELLED
- `provider`: geezsms/console/httpApi
- `errorMessage`: Detailed failure reason
- `raw`: Raw provider response
- `providerMessageId`: GeezSMS `api_log_id` from response body (null if absent, never timestamp-generated)

## Penalty Rules

| Method | Description |
|--------|-------------|
| `NONE` | No penalties |
| `FIXED_DAILY` | Fixed daily penalty (`dailyAmountMinor`) |
| `PROGRESSIVE_DAILY` | Increasing daily penalty (`stepAmountMinor` per day) |
| `CUSTOM_RULE` | Tiered rules (`rules: [{fromDay, toDay\|null, amountMinor}]` — must start at day 1, contiguous, no overlap) |
| `FIXED_ONE_TIME` | One-time penalty (`oneTimeAmountMinor`) |

Default rule: Days 1–5 = 10 ETB/day, Day 6+ = 20 ETB/day.

All amounts are **minor units (1/100 ETB) as strings** — the mobile app converts ETB → minor on input.

**Rule lifecycle** (all audited): rules are created enabled or disabled, activated/deactivated at any time,
and **archived** (soft delete) when they are already in use by penalties or schedule assignments.
Unused rules are hard-deleted. A scheduled rule can be restored but comes back **disabled**.
`usageCount` (increment-only, race-free) and `scheduleCount` show how much a rule is relied on.

**Preview** (`POST /penalties/rules/preview`) dry-runs a rule — saved or unsaved — against a due date
and returns the exact per-day amounts the scanner would charge.

**Assignment**: `penaltyRuleId` on a schedule; missing/archived rules are rejected. Schedules without
their own rule fall back to the default rule.

## Payment Allocation, Credit & Reversal

Payments are classified **server-side** (never trusted from the client):

| Type | Meaning |
|------|---------|
| `FULL` | Covered one occurrence exactly |
| `PARTIAL` | Did not fully cover the targeted installment(s) |
| `ADVANCE` | Paid ahead with nothing due yet |
| `OVERPAYMENT` | Paid more than due — the excess became member credit |
| `CREDIT_APPLIED` | Legacy bookkeeping row — **not cash** |
| `null` (LEGACY) | Pre-upgrade row whose class is unknown — real cash, stays in totals |

- **Allocation modes** on `POST /payments`: `OLDEST` (default, FIFO across open installments),
  `MANUAL` (explicit `occurrenceIds`, max 500), `CREDIT` (hold the whole amount as credit).
  Every allocation records the principal/penalty split in `payment_allocations`.
- **Credit ledger** (`credit_ledger`): append-only — `RECEIVED` (overpayment),
  `ALLOCATED` (applied to charges), `REFUNDED` (returned on reversal). Balance = ΣRECEIVED − ΣALLOCATED − ΣREFUNDED.
  `POST /payments/apply-credit` allocates the balance directly in one transaction and creates **no fake payment row** —
  cash collected always equals real payments only.
- **Reversal** (`POST /payments/:id/reverse`, reason required): undoes the payment's allocations
  and refunds **only credit still available** (clamped at zero — credit already spent stays spent).
  Idempotent; legacy payments that predate allocation tracking are rejected with `422` rather than guessing splits.
- **Custom payment methods**: settings-managed names (`GET/PUT /settings/payment-methods`).
  Choosing a custom method stores `method='OTHER'` + `methodCustom` (the enum is untouched).

## Reports & Dashboard Cash Rules

"Collected cash" is defined consistently everywhere (reports, dashboard, exports):
`reversed_at IS NULL AND (type IS NULL OR type <> 'CREDIT_APPLIED')` — reversed payments and
legacy credit rows are never income. Refunds are reported separately by reversal date, plus a
credit-ledger breakdown (received / allocated / refunded / unallocated) and a payment-type breakdown.
The dashboard adds due-today totals, month refunds, credit-as-liability, and a 30-day payment-method donut.
Member statements export to PDF and Excel (`GET /reports/statement/:memberId/export/pdf|excel`).

## Database Schema (Key Tables)

- `admins` — Single admin enforcement
- `members` — Member profiles with normalized phones
- `payment_schedules` — Rule definitions for recurring payments (incl. `penalty_rule_id`)
- `schedule_occurrences` — Concrete due dates for members
- `penalties` — Per-day penalty records with unique constraint
- `penalty_rules` — Rule definitions with archive (`deleted_at`), `usage_count`, versioning
- `payments` — Cash receipts with `type`, `method_custom`, `transaction_reference`, reversal fields
- `payment_allocations` — Per-payment principal/penalty split against installments
- `credit_ledger` — Append-only member credit movements (RECEIVED/ALLOCATED/REFUNDED)
- `sms_logs` — Outbox and delivery status logs
- `notification_jobs` — Background job queue
- `settings` — JSON configuration (sms_provider, reminders, penalties, payments)
- `audit_logs` — Append-only trail (auth, member, payment, penalty, report, settings events)

## API Endpoints

Base URL: `/api/v1`. Interactive Swagger docs: **`GET /api/docs`**.

### Public
| Method & path | Purpose |
|--------------|---------|
| `GET /healthz` | API + DB health check (`{ ok, db, environment, timezone }`) |
| `GET /debug/outbound-ip` | Public IP for GeezSMS whitelist verification |
| `POST /auth/setup` | Create the first admin (requires `SETUP_TOKEN`) |
| `POST /auth/login` | Sign in → access + refresh token |
| `POST /auth/refresh` | Rotate the refresh token |
| `GET /auth/setup-status` | Whether the first admin exists yet |
| `POST /auth/request-recovery` / `POST /auth/reset-password` | Password recovery via `SETUP_TOKEN` |

### Authenticated (Bearer token)
| Resource | Endpoints |
|---------|-----------|
| Session | `GET /auth/me`, `POST /auth/logout`, `POST /auth/logout-all`, `POST /auth/change-password` |
| Dashboard | `GET /dashboard` |
| Members | `GET /members`, `POST /members`, `GET /members/search`, `GET /members/:id`, `PUT /members/:id`, `POST /members/:id/archive|restore`, `DELETE /members/:id`, `GET/POST /members/:id/summary`, `GET /members/duplicates`, `GET /members/:id/statement`, `GET /members/:id/sms` |
| Schedules | `GET /schedules`, `POST /schedules`, `GET /schedules/:id`, `PUT /schedules/:id`, `POST /schedules/:id/pause|resume|cancel`, `GET /schedules/occurrences`, `POST /schedules/occurrences/:id/not-paid|extend` |
| Payments | `GET /payments` (`?type=`/`?reversed=`), `GET /payments/member/:memberId`, `GET /payments/:id`, `POST /payments` (allocation modes), `POST /payments/apply-credit`, `POST /payments/:id/reverse` |
| Penalties | `GET /penalties`, `GET/POST /penalties/rules`, `GET /penalties/rules/:id`, `PUT /penalties/rules/:id`, `DELETE /penalties/rules/:id`, `POST /penalties/rules/preview`, `POST /penalties/rules/:id/activate|deactivate|restore`, `POST /penalties/manual`, `POST /penalties/run-scan`, `POST /penalties/:id/waive|cancel` |
| SMS | `GET /sms/logs`, `GET /sms/stats` (incl. `providerHealth`), `POST /sms/send`, `GET/PUT /sms/templates`, `POST /sms/templates/preview`, `POST /sms/test`, `POST /sms/test/trigger-overdue-scan` |
| Reports | `GET /reports`, `GET /reports/export/pdf|excel`, `GET /reports/statement/:memberId/export/pdf|excel` |
| Settings | `GET /settings`, `GET/PUT /settings/sms-provider`, `GET/PUT /settings/reminders`, `GET/PUT /settings/payment-methods`, `PUT /settings/:key` |
| Admin | `GET /admin/profile`, `PUT /admin/profile`, `GET /admin/audit-logs` |

## Environment Variables (from `.env.example`)

| Variable | Default | Purpose |
|---|---|---|
| `NODE_ENV` | `development` | Runtime mode (`development` / `test` / `production`) |
| `PORT` | `4000` | HTTP port |
| `DATABASE_URL` | — | PostgreSQL connection string (never commit) |
| `REDIS_URL` | — | Redis connection; optional, only needed when `QUEUE_BACKEND=bullmq` |
| `QUEUE_BACKEND` | `postgres` | Job queue backend: `postgres` (default, in-process) or `bullmq` (Redis) |
| `WORKER_ENABLED` | `true` | Run the background worker/scanner |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | — | 32+ char secrets (never commit) |
| `JWT_ACCESS_TTL` / `JWT_REFRESH_TTL` | `30m` / `30d` | Access/refresh token lifetimes |
| `CORS_ORIGINS` | `*` | Comma-separated origins; in production set explicit origins (the API logs a loud warning if `*` or unset in production) |
| `TRUST_PROXY` | `false` | Set `true` behind a TLS-terminating proxy (e.g. Render) |
| `LOG_LEVEL` | `info` | Log level |
| `APP_TIMEZONE` | `Africa/Addis_Ababa` | Calendar timezone used for all date decisions |
| `CURRENCY` / `CURRENCY_SYMBOL` | `ETB` / `Birr` | Display currency |
| `RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX` | `60000` / `300` | Global API rate limit |
| `AUTH_RATE_LIMIT_MAX` | `8` | Auth endpoint rate limit |
| `MAX_LOGIN_ATTEMPTS` / `LOGIN_LOCK_MINUTES` | `5` / `15` | Login attempt cap and lock duration |
| `SMS_RATE_LIMIT_MAX` / `SMS_RATE_LIMIT_WINDOW_MS` | `30` / `60000` | SMS send/test rate limit |
| `EXPORT_RATE_LIMIT_MAX` / `EXPORT_RATE_LIMIT_WINDOW_MS` | `5` / `60000` | Report export rate limit |
| `RECOVERY_RATE_LIMIT_MAX` / `RECOVERY_RATE_LIMIT_WINDOW_MS` | `3` / `3600000` | Password recovery endpoints rate limit |
| `PENALTY_SCAN_RATE_LIMIT_MAX` / `PENALTY_SCAN_RATE_LIMIT_WINDOW_MS` | `5` / `60000` | `POST /penalties/run-scan` rate limit |
| `BASE_URL` | `http://localhost:4000` | Public base URL |
| `SETUP_TOKEN` | — | One-time token for creating the first admin |
| `SMS_ENABLED` / `SMS_PROVIDER` | `true` / — | SMS switch; provider `geezsms`, `console` or `httpApi` |
| `GEEZSMS_SENDER` / `GEEZSMS_SHORTCODE_ID` | — | GeezSMS sender / shortcode (contract: sender=OneCo, shortcode_id=1525) |
| `SMS_FAILURE_THRESHOLD` | `5` | Consecutive live-send failures before the loud provider alert |
| `SENTRY_DSN` | — | Opt-in error tracking; without it no events leave the process |
| `BACKUP_KEEP` | `14` | Local backup files retained |
| `BACKUP_PASSPHRASE` | — | Passphrase for encrypting local backups (optional) |

## Timezone

Every calendar decision is made in **`APP_TIMEZONE`** (default `Africa/Addis_Ababa`, UTC+3, no DST) — never in the server's local time. Render runs in UTC, so raw `new Date()` accessors would shift every schedule by three hours.

- **Scheduler hours are local wall time.** `DAILY_ROLLOVER` (00:05), `GENERATE_OCCURRENCES` (04:30), `DUE_REMINDER_SCAN` (06:00), `OVERDUE_PENALTY_SCAN` (06:15), `DUE_TODAY_SCAN` (07:00) and `OVERDUE_SMS_SCAN` (configurable hour) are converted with `localWallTimeToUtc()` — 07:00 Addis is 04:00 UTC.
- **"Today" is local.** `todayIn()` in `src/lib/dates.ts` supplies the calendar day used by the `DUE_TODAY` / `OVERDUE` / `DUE_REMINDER` scans, the `auto:<TYPE>:<occId>:<date>` idempotency keys, and penalty day counting.
- **Idempotency-key hours are local.** `hourIn()` (same module) supplies the hour in `job:RETRY_FAILED_SMS:<date>:<hour>` keys, so the key always matches the local date next to it.
- Example: at `2026-12-05T21:30:00Z` it is already `2026-12-06 00:30` in Addis — "today" is `2026-12-06`, and an occurrence due on 2026-12-06 counts as due today.

Any new date/hour question should go through `src/lib/dates.ts` rather than raw `new Date()` accessors. (Two display-only spots still use server time: the receipt-number year in `src/lib/ids.ts` and report footer timestamps.)

## Deployment

### Development
```powershell
cd backend
npm install
npx prisma migrate deploy
npm run seed
npm run setup-admin
npm run build
npm run dev       # Development API + worker on http://localhost:4000
```

### Production (Docker)
```bash
docker compose up -d --build
docker compose exec api npx prisma db seed
docker compose exec api node dist/scripts/setupAdmin.js
```

### Production (Render)
Deployment is configured via `render.yaml` (Render Blueprint). Push to `main` triggers automatic deploy:
1. `npm ci --include=dev`
2. `npx prisma generate`
3. `npx prisma migrate deploy`
4. `npx prisma db seed`
5. `npm run build`

**Before deploying SMS changes**: Run `cancel_jobs.js` against the Render DB to clear stale jobs:
```bash
DATABASE_URL=<render-db-url> node cancel_jobs.js
```
This prints the count of pending/running/failed SEND_SMS and RETRY_FAILED_SMS jobs and waits for confirmation before cancelling.

**One-off data fixes** (safe, idempotent, print before/after):
```bash
DATABASE_URL=<render-db-url> node backend/fix_birr.js          # doubled "Birr Birr" in templates + logs
```

## Security Considerations

- Admin account enforced at database level (cannot create second admin)
- All secrets (GEEZSMS_TOKEN, DATABASE_URL) must be set in environment/secrets manager, never in code
- `.env` is in `.gitignore` and never committed
- DATABASE_URL and other credentials never returned in API responses
- Rate limiting enabled (300 requests per 60 seconds)
- IP whitelist verification via `GET /api/v1/debug/outbound-ip`
- Access tokens expire in 15 min; refresh tokens rotate on every use and die after 30 days idle; a password change bumps `tokenVersion` and revokes every session instantly

## Observability

The system logs extensively at every decision point:
- Provider selection (GeezSMS vs Console fallback)
- Phone normalization and validation
- Adapter request/response details (URL with token masked, HTTP status, raw body)
- Retry attempts and failures
- Job queue status
- Provider health: loud `possible token balance or provider problem` error after `SMS_FAILURE_THRESHOLD` (default 5) consecutive live-send failures; current streak in `GET /api/v1/sms/stats` → `providerHealth`
- Startup configuration: resolved provider, SMS_ENABLED, token present (not value), sender, shortcode_id, database pool warm-up

## Known Fixes Applied

1. **GeezSMS adapter contract**: GET with `sender=OneCo` and `shortcode_id=1525`
2. **Numeric token rejection**: Rejects numeric-only `GEEZSMS_TOKEN`
3. **Retry cap enforcement**: `retryCount < maxRetries` allows exactly 3 retries
4. **providerMessageId**: Extracted from response `api_log_id`, null if absent (no timestamp generation); the console adapter returns null — the correlation id lives in `logs/sms-outbox.log`
5. **DUE_TODAY/OVERDUE dedup**: One occurrence on one calendar day gets only one automatic SMS
6. **Loud Console fallback**: Warning logged with reason when falling back
7. **Cancel script**: `cancel_jobs.js` clears stale SEND_SMS jobs before deploy
8. **Oromo template fix**: Removed trailing " dha" that caused "Birr Birr" duplication
9. **Single automatic-SMS path**: `queueAutomaticSms()` always creates the `sms_log` row first (`auto:<TYPE>:<occId>:<date>` key) and delivers through the job queue — the old direct GeezSMS call bypassed retries/idempotency and could send duplicates on a timed-out response
10. **Correct messageType**: Automatic SMS is stored as `DUE_REMINDER`/`DUE_TODAY`/`OVERDUE`/`PENALTY`, never `MANUAL`; `backend/relabel_auto_sms.js` relabels historical rows by idempotency-key prefix (prints counts, asks for confirmation, never runs automatically)
11. **SIMULATED status**: Console sends end as `SIMULATED` with `deliveredAt` null and are excluded from the delivered rate (migration `20261206120000_sms_status_simulated`)
12. **Dead sms_log handling**: A missing `sms_log` logs an error and returns `FAILED` with no `P2025`; the `SEND_SMS` job is marked dead (`DeadJobError`) instead of retrying forever
13. **Penalty idempotency + race**: `applyPenaltiesForOccurrence()` respects the `(occurrence_id, penalty_date)` unique constraint (P2002 skip) and updates `penaltyMinor` by `increment`, so the 06:15 penalty scan and the overdue SMS scan can run concurrently without erasing each other's days
14. **Timezone**: All scheduler hours, idempotency-key date/hour parts and "today" use `APP_TIMEZONE` via `hourIn()`/`todayIn()` — see the Timezone section
15. **Provider failure monitoring**: `SMS_FAILURE_THRESHOLD` (default 5) consecutive live-send failures log a loud "possible token balance or provider problem" error, and `GET /api/v1/sms/stats` exposes `providerHealth: { consecutiveFailures, lastError, lastSuccessAt }` (in-memory, derived from recent `sms_logs` after a restart)
16. **Doubled currency**: `moneyVar()` already appends " Birr" to every money value; `backend/fix_birr.js` removes a literal currency word from stored templates and historical `sms_logs` (idempotent, run per database)
17. **Fast open, persistent session (mobile)**: the app restores the session from local storage using the JWT `exp` claim (instant open, no network), keeps tokens across transient refresh failures, and only revokes on an explicit 401/403, app deletion, >30-day idle, password change, or Logout
18. **Startup & request performance (backend)**: Prisma pool warmed at listen, embedded worker boot deferred 3 s, `requireAuth` admin row cached for 15 s (invalidated on every `tokenVersion` bump), and `payments`/`sms_logs` indexed on `created_at`

## License

UNLICENSED — Copyright (c) MembaPay 2026
