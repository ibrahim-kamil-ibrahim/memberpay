# MembaPay

Administrator-controlled member management, payment scheduling, penalty calculation, SMS reminder, and financial reporting platform. Designed for single-admin operation — members do not log in.

## Overview

MembaPay lets a single administrator:

- Manage members (create/edit/search) with Ethiopian phone validation
- Schedule payments with ONE_TIME, DAILY, WEEKLY, MONTHLY, CUSTOM, and EXPLICIT_DATES recurrence
- Apply tiered penalty rules (NONE, FIXED_DAILY, PROGRESSIVE_DAILY, CUSTOM_RULE, FIXED_ONE_TIME)
- Send automatic SMS reminders via GeezSMS (due-today, advance reminder, overdue)
- Generate financial reports with PDF/Excel export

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
| `FIXED_DAILY` | Fixed daily penalty |
| `PROGRESSIVE_DAILY` | Increasing daily penalty |
| `CUSTOM_RULE` | Custom rule with params |
| `FIXED_ONE_TIME` | One-time penalty |

Default rule: Days 1–5 = 10 ETB/day, Day 6+ = 20 ETB/day.

## Database Schema (Key Tables)

- `admins` — Single admin enforcement
- `members` — Member profiles with normalized phones
- `payment_schedules` — Rule definitions for recurring payments
- `schedule_occurrences` — Concrete due dates for members
- `penalties` — Per-day penalty records with unique constraint
- `sms_logs` — Outbox and delivery status logs
- `notification_jobs` — Background job queue
- `settings` — JSON configuration (sms_provider, reminders, penalties, payments)

## API Endpoints (Key Ones)

- `GET /api/v1/healthz` — API & DB health check
- `GET /api/v1/debug/outbound-ip` — Public IP for GeezSMS whitelist verification
- `GET/POST /api/v1/sms/send` — Manual SMS sending
- `GET /api/v1/sms/logs` — SMS delivery logs
- `GET /api/v1/sms/stats` — SMS statistics
- `POST /api/v1/sms/test/trigger-overdue-scan` — Manually trigger overdue scan
- `GET /api/v1/settings` — SMS provider configuration
- `GET /api/v1/auth/login` — Admin authentication
- `GET /api/v1/members` — Member management
- `GET /api/v1/payments` — Payment recording and history
- `GET /api/v1/penalties` — Penalty rules and calculations
- `GET /api/v1/reports` — Financial reports

## Environment Variables (from `.env.example`)

```
SMS_ENABLED=true
SMS_PROVIDER=geezsms
GEEZSMS_TOKEN=          # Set in Render/dashboard env (never commit)
GEEZSMS_SENDER=OneCo    # Approved sender name
GEEZSMS_SHORTCODE_ID=1525  # Approved shortcode
DATABASE_URL=           # PostgreSQL connection string (never commit)
BASE_URL=http://localhost:4000
APP_TIMEZONE=Africa/Addis_Ababa   # Calendar decisions never use server-local time
```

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

## Security Considerations

- Admin account enforced at database level (cannot create second admin)
- All secrets (GEEZSMS_TOKEN, DATABASE_URL) must be set in environment/secrets manager, never in code
- `.env` is in `.gitignore` and never committed
- DATABASE_URL and other credentials never returned in API responses
- Rate limiting enabled (300 requests per 60 seconds)
- IP whitelist verification via `GET /api/v1/debug/outbound-ip`

## Observability

The system logs extensively at every decision point:
- Provider selection (GeezSMS vs Console fallback)
- Phone normalization and validation
- Adapter request/response details (URL with token masked, HTTP status, raw body)
- Retry attempts and failures
- Job queue status
- Provider health: loud `possible token balance or provider problem` error after `SMS_FAILURE_THRESHOLD` (default 5) consecutive live-send failures; current streak in `GET /api/v1/sms/stats` → `providerHealth`
- Startup configuration: resolved provider, SMS_ENABLED, token present (not value), sender, shortcode_id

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

## License

UNLICENSED — Copyright (c) MembaPay 2026
