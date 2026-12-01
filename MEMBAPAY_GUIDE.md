# MembaPay — Complete Application Documentation

## 1. Overview
**MembaPay** is an administrator-controlled member management, payment scheduling, penalty calculation, SMS reminder, and financial reporting platform.

- **Single-Admin Architecture**: Only one administrator account can exist (enforced at both the API and PostgreSQL trigger/index level). Members do not log in.
- **Financial Precision**: All money values are stored and calculated as `BIGINT` integer minor units (`1/100 ETB`, e.g., `12550` = `125.50 Birr`) — floating-point arithmetic is never used.
- **Timezone**: `Africa/Addis_Ababa` is used for calendar due dates, overdue calculations, and daily background scans.
- **Bilingual Support**: Full **English (`en`)** and **Afaan Oromoo (`om`)** support in both the Flutter UI and SMS templates.

---

## 2. Technology Stack

| Layer | Technologies |
| :--- | :--- |
| **Mobile (`mobile/`)** | Flutter 3.x, Dart, `flutter_bloc` (Cubit), `go_router`, `dio`, `get_it`, `flutter_secure_storage`, `local_auth`, `intl`, `open_filex`, Material 3 |
| **Backend (`backend/`)** | Node.js, Express.js, TypeScript, Prisma ORM, Zod validation, JWT (`jsonwebtoken`), `bcryptjs`, `pdfkit`, `exceljs`, `swagger-ui-express`, `pino`, Vitest |
| **Database** | PostgreSQL (`prisma/schema.prisma`) with `CHECK` constraints, UUID keys, `updated_at` triggers, and single-admin trigger |
| **Background Queue** | PostgreSQL persistent job queue (`SELECT ... FOR UPDATE SKIP LOCKED`) with optional BullMQ + Redis dispatch (`QUEUE_BACKEND=bullmq`) |
| **Infrastructure** | Docker, Docker Compose (`docker-compose.yml`), `pg_dump` backup script |

---

## 3. Repository Structure

```text
Member/
├── backend/
│   ├── prisma/
│   │   ├── schema.prisma          # PostgreSQL data models
│   │   ├── seed.ts                # Default penalty rule, settings & Oromoo/English SMS templates
│   │   └── migrations/            # SQL migrations + DB integrity triggers/constraints
│   ├── src/
│   │   ├── app.ts                 # Express app, middleware, /api/docs, /api/v1/* routes
│   │   ├── index.ts               # API server + embedded worker entrypoint
│   │   ├── worker.ts              # Standalone background worker entrypoint
│   │   ├── config/env.ts          # Zod-validated environment configuration
│   │   ├── db/prisma.ts           # Prisma client & transaction helper
│   │   ├── docs/openapi.ts        # OpenAPI 3.0 specification
│   │   ├── jobs/                  # Job handlers & recurring scan scheduler
│   │   ├── lib/                   # Money, dates, Ethiopian phone normalization, tokens, serialize
│   │   ├── middleware/            # Auth, rate limiting, Zod validation, error handling
│   │   ├── queue/                 # PostgreSQL / BullMQ persistent job queue
│   │   ├── routes/                # auth, dashboard, members, schedules, payments, penalties, sms, reports, settings, admin
│   │   ├── scripts/               # setupAdmin.ts, setPassword.ts, backup.ts
│   │   ├── services/              # Core business logic (auth, balance, dashboard, member, payment, penalty, report, schedule, settings, sms, audit)
│   │   └── sms/                   # SmsAdapter interface, ConsoleSmsAdapter, HttpApiSmsAdapter
│   ├── test/                      # Vitest unit & API tests
│   ├── .env.example
│   └── Dockerfile
├── mobile/
│   └── lib/
│       ├── core/                  # app_config, app_theme, app_strings (EN/OM), api_client, token_storage, app_router, service_locator, money_format
│       ├── features/              # auth, dashboard, members, payments, sms, reports, settings
│       ├── shared/widgets/        # Reusable Material 3 UI components (common_widgets.dart)
│       └── main.dart
├── docker-compose.yml
└── README.md
```

---

## 4. Database Tables (`backend/prisma/schema.prisma`)
1. `admins` — Single administrator account (`enforce_single_admin` trigger + unique index).
2. `refresh_tokens` — Hashed refresh tokens with rotation and revocation.
3. `members` — Member profile, normalized phone, default amount, credit balance, status (`ACTIVE`, `INACTIVE`, `ARCHIVED`).
4. `payment_schedules` — `ONE_TIME`, `DAILY`, `WEEKLY`, `MONTHLY`, `CUSTOM`, `EXPLICIT_DATES`.
5. `schedule_occurrences` — Individual installments with `amount_minor`, `paid_minor`, `penalty_minor`, `waived_minor`, `penalty_paid_minor`, and `status`.
6. `payments` — Recorded cash/bank/mobile-money transactions with `idempotency_key` and `receipt_number`.
7. `payment_receipts` — Unique receipt records linked to payments.
8. `penalty_rules` — Versioned penalty rules (`NONE`, `FIXED_DAILY`, `PROGRESSIVE_DAILY`, `CUSTOM_RULE`, `FIXED_ONE_TIME`).
9. `penalties` — Per-day/per-occurrence penalty records with unique `(occurrence_id, penalty_date)` constraint.
10. `sms_templates` — Editable Afaan Oromoo (`om`) and English (`en`) templates.
11. `sms_logs` — Outbox and delivery status logs with idempotency keys and retry counts.
12. `notification_jobs` — Persistent background job queue.
13. `settings` — JSON application settings (`reminders`, `sms_provider`, `penalties`, `payments`).
14. `audit_logs` — Immutable audit trail for admin actions and manual adjustments.

---

## 5. Backend REST API (`/api/v1/`)
Interactive Swagger documentation is available at `GET /api/docs` (and JSON at `GET /api/docs.json`).

| Prefix | Capabilities |
| :--- | :--- |
| `/api/v1/healthz` | API & PostgreSQL health check |
| `/api/v1/auth` | `setup-status`, `setup`, `login`, `refresh`, `logout`, `logout-all`, `change-password`, `request-recovery`, `reset-password`, `me` |
| `/api/v1/dashboard` | Live totals, member counts, today's due, overdue occurrences, recent payments, 30-day & 12-month charts, SMS stats |
| `/api/v1/members` | List, search, create, update, get, complete summary, archive, restore, delete (protected if financial records exist) |
| `/api/v1/schedules` | List, occurrences calendar (`upcoming`, `overdue`, `open`, `all`), create, update future open occurrences, pause, resume, cancel |
| `/api/v1/payments` | List, member history, record payment (full, partial, overpayment credit, idempotency), apply member credit |
| `/api/v1/penalties` | List penalties, list/create/update rules, add manual penalty, run penalty scan, waive (with required reason), cancel |
| `/api/v1/sms` | Send manual SMS (single/selected/all active), logs, stats, list/update/preview templates |
| `/api/v1/reports` | `daily`, `weekly`, `monthly`, `yearly`, `custom` reports; `export/pdf` and `export/excel` |
| `/api/v1/settings` | Get masked settings, update `sms-provider`, `reminders`, and general keys |
| `/api/v1/admin` | Get/update admin profile, list audit logs |

---

## 6. Mobile App UI/UX & Screens (`mobile/lib/`)

### Design System (`core/theme/app_theme.dart`)
- **Colors**: Primary Navy `#14213D`, Primary Blue `#2563EB`, Background `#F6F8FC`, White Surface `#FFFFFF`, Border `#E2E8F0`, Success `#16A34A`, Warning `#F59E0B`, Danger `#DC2626`, Info `#0EA5E9`.
- **Components (`shared/widgets/common_widgets.dart`)**: `ResponsiveLayout`, `AppPrimaryButton`, `AppSecondaryButton`, `AppSectionHeader`, `AppStatCard`, `AppMemberAvatar`, `StatusBadge`, `LoadingStateView` (skeleton cards), `ErrorStateView`, `EmptyStateView`, `AppSettingsTile`, `showConfirmDialog`.
- **Navigation (`core/router/app_router.dart`)**: Material 3 `NavigationBar` with 4 main tabs (**Dashboard**, **Members**, **Payments**, **Settings**) plus sub-routes for all detail, form, SMS, and report screens.

### All 17 Screens
1. **Splash Screen** (`features/auth/splash_screen.dart`): Branded navy screen with fade/scale animation, biometric lock check (`local_auth`), and JWT session restore.
2. **Admin Login** (`features/auth/login_screen.dart`): Username/password form, password visibility toggle, `EN`/`OM` language switcher.
3. **Dashboard** (`features/dashboard/dashboard_screen.dart`): Greeting header, 4 financial KPI cards, 4 quick actions, Today's Due, Overdue Members, Recent Payments.
4. **Members List** (`features/members/members_list_screen.dart`): Search bar, status filter chips (`ALL`, `ACTIVE`, `INACTIVE`, `ARCHIVED`), member cards with initials & balance, Add Member FAB.
5. **Add Member** & 6. **Edit Member** (`features/members/member_form_screen.dart`): Sections for Personal Info (Ethiopian phone validation `09xx`/`07xx`/`+251`), Payment Info (Default ETB amount, Status), and Notes.
7. **Member Detail** (`features/members/member_detail_screen.dart`): Profile card, Paid/Outstanding/Penalties metrics, quick actions, Active Schedules, Payment History, Penalty History.
8. **Payments Hub** (`features/payments/payments_hub_screen.dart`): Collected/Outstanding summary banner + navigation cards to all payment modules.
9. **Record Payment** (`features/payments/record_payment_screen.dart`): Member selector with outstanding balance, ETB amount input + live remaining/credit preview, selectable Payment Method cards (`CASH`, `BANK_TRANSFER`, `MOBILE_MONEY`, `OTHER`), notes, SMS switch, `idempotencyKey`.
10. **Payment Schedules** (`features/payments/schedules_screen.dart`): Status filters, schedule cards with Pause/Resume/Cancel, New Schedule bottom sheet.
11. **Payment Calendar** (`features/payments/payment_calendar_screen.dart`): Interactive monthly calendar with due-date indicators + `Upcoming`/`Overdue`/`Open`/`All` filter.
12. **Payment History** (`features/payments/payment_history_screen.dart`): Transaction summary header, search by member/receipt, payment method filter chips.
13. **Penalty Management** (`features/payments/penalty_management_screen.dart`): Two tabs (`Penalties` with Waive dialog requiring reason; `Rules` showing configured rules & versions).
14. **SMS Center** (`features/sms/sms_center_screen.dart`): Bulk/single SMS composer with character counter, confirmation dialog, and SMS delivery logs.
15. **SMS Templates** (`features/sms/sms_templates_screen.dart`): View & edit `OM`/`EN` templates with supported placeholders.
16. **Financial Reports** (`features/reports/reports_screen.dart`): `DAILY`/`WEEKLY`/`MONTHLY`/`YEARLY` periods, KPI breakdown, payment method progress bars, PDF & Excel export (`open_filex`).
17. **Settings & Admin Profile** (`features/settings/settings_screen.dart`, `admin_profile_screen.dart`): Language (`EN`/`OM`), Biometric Lock toggle, SMS Provider configuration dialog, Admin Profile edit, Change Password, and Logout confirmation.

---

## 7. Running, Testing & Building

### Backend
```powershell
cd backend
npm install
npx prisma migrate deploy
npm run seed
npm run setup-admin
npm run build
npm run dev       # Development API + worker on http://localhost:4000
npm test          # Vitest suite
```

### Mobile (Flutter)
```powershell
cd mobile
flutter pub get
flutter analyze
flutter test
flutter run --dart-define=API_BASE_URL=http://10.0.2.2:4000/api/v1
flutter build apk --debug
```
*(For a physical Android device, replace `10.0.2.2` with your PC's local IP address; for production, point `API_BASE_URL` to your HTTPS API domain and run `flutter build apk --release`.)*

### Docker Compose (Production)
```bash
docker compose up -d --build
docker compose exec api npx prisma db seed
docker compose exec api node dist/scripts/setupAdmin.js
```

