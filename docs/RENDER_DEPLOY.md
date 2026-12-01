# Deploying the MembaPay Backend to Render

This guide deploys `backend/` (Express + TypeScript + Prisma) to Render as a
web service with a managed PostgreSQL database, using the `render.yaml`
Blueprint at the repo root.

**Result:** `https://membapay-api.onrender.com` — API, Swagger docs and the
background scheduler running in-process.

---

## Prerequisites

- A GitHub account with this repository (`ibrahim-kamil-ibrahim/memberpay`)
- A free Render account — sign up at [dashboard.render.com](https://dashboard.render.com)
  (no credit card required for the free plan)
- Nothing else: Node, PostgreSQL and Redis are **not** needed locally for this

---

## Path A — Blueprint (recommended, ~10 minutes)

The repo already contains a `render.yaml` that defines both the web service
and the database.

1. In the Render Dashboard click **New → Blueprint**.
2. Connect/select GitHub and choose the **memberpay** repository.
3. Render detects `render.yaml` at the repo root. Review the two resources it
   will create:
   - `membapay-api` — web service (Node, `rootDir: backend`)
   - `membapay-db` — managed PostgreSQL
4. Click **Apply**. The first deploy runs:
   ```
   npm ci
   npx prisma generate
   npx prisma migrate deploy   # applies all 6 migrations (idempotent)
   npm run build               # tsc → dist/
   npm start                   # node dist/index.js
   ```
5. Wait for the deploy to go green (3–5 minutes the first time) and open the
   service URL.

## Path B — Manual web service (if you prefer clicking through)

1. **New → Web Service** → select the repo → branch `main`.
2. Settings:
   | Field | Value |
   |---|---|
   | Root Directory | `backend` |
   | Runtime | Node |
   | Build Command | `npm ci && npx prisma generate && npx prisma migrate deploy && npm run build` |
   | Start Command | `npm start` |
   | Health Check Path | `/api/v1/healthz` |
3. **New → PostgreSQL** → name it `membapay-db`, plan Free → copy its
   **Internal Database URL**.
4. In the web service **Environment** tab add:

   | Key | Value |
   |---|---|
   | `DATABASE_URL` | paste the internal URL from step 3 |
   | `NODE_ENV` | `production` |
   | `NODE_VERSION` | `22` |
   | `JWT_ACCESS_SECRET` | any random 32+ chars |
   | `JWT_REFRESH_SECRET` | any random 32+ chars |
   | `SETUP_TOKEN` | any random string (used once, below) |
   | `BASE_URL` | `https://<your-service>.onrender.com` |
   | `QUEUE_BACKEND` | `postgres` |
   | `WORKER_ENABLED` | `true` |
   | `TRUST_PROXY` | `true` |
   | `CORS_ORIGINS` | `*` |
   | `APP_TIMEZONE` | `Africa/Addis_Ababa` |

5. Save → the service builds and deploys.

---

## Verify it's alive

```bash
curl https://membapay-api.onrender.com/api/v1/healthz
```

Expected:

```json
{"success":true,"data":{"ok":true,"db":"up","environment":"production","timezone":"Africa/Addis_Ababa"}}
```

Swagger UI: `https://membapay-api.onrender.com/api/docs`

---

## Create the first administrator

The database starts empty (single-admin policy is enforced in the DB). Use
`SETUP_TOKEN` **once**:

1. Copy the generated `SETUP_TOKEN` value from the service's **Environment**
   tab (Blueprint) or the value you set (Path B).
2. Create the admin (pick your own password):

```bash
curl -X POST https://membapay-api.onrender.com/api/v1/auth/setup \
  -H "Content-Type: application/json" \
  -d '{"setupToken":"PASTE_SETUR_TOKEN_HERE","username":"admin","password":"YourStrongPass123!","fullName":"Administrator"}'
```

3. Log in and confirm:

```bash
curl -X POST https://membapay-api.onrender.com/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"YourStrongPass123!"}'
```

After the first admin exists, `/auth/setup` is permanently rejected by the
database trigger — the token is no longer useful and can be deleted from the
environment.

---

## Point the Flutter app at Render

The app reads its API URL from the `API_BASE_URL` compile-time define:

```powershell
# Running on an emulator (no change needed, this is the default):
flutter run

# Running against Render (physical device or emulator):
flutter run --dart-define=API_BASE_URL=https://membapay-api.onrender.com/api/v1

# Release APK:
flutter build apk --release --dart-define=API_BASE_URL=https://membapay-api.onrender.com/api/v1
```

Android releases also require cleartext-free HTTPS — Render serves TLS, so no
manifest changes are needed.

---

## How deploys work

- Pushing to `main` triggers an automatic redeploy.
- Because `rootDir: backend` is set, **only** changes under `backend/` trigger
  a build (mobile/docs changes don't).
- `npx prisma migrate deploy` runs on every build — new
  `prisma/migrations/*` folders are applied automatically and existing ones
  are skipped (safe to run repeatedly).
- The background scheduler, penalty scans and SMS queue run **inside the web
  service** (`WORKER_ENABLED=true`) — no separate worker or Redis is required
  (`QUEUE_BACKEND=postgres`).

---

## Free-plan limits you should know

| Limit | Detail | What to do |
|---|---|---|
| **Free Postgres expires after 30 days** | Then a 14-day grace period, after which Render **deletes the database and its data**. 1 GB storage, no backups, one per workspace. | Before day 30: upgrade `membapay-db` to a paid plan (from ~$6/mo), or export data with `npm run backup` (pg_dump) / `psql` |
| Web service sleeps | Spins down after 15 min idle → first request takes ~60 s to wake | Acceptable for demos; upgrade to a Starter plan for always-on |
| 750 free instance hours/month | Shared across all free services in the workspace | Monitor on the Billing page |
| No persistent disk (free) | Filesystem is wiped on every deploy/restart | All data lives in Postgres — nothing to persist locally |

**Production recommendation:** `membapay-api` on Starter (`0.5c-512mb`) +
`membapay-db` on `0.1c-256mb` or larger — roughly $7/month, always-on, with
backups.

---

## SMS delivery

Out of the box the app uses the **console adapter**: messages are written to
the `sms_logs` table and printed in the logs, but **nothing is sent to real
phones**. To enable live delivery, open the admin app → **Settings → SMS
Provider Configuration** and enter your Ethiopian/HTTP gateway endpoint, auth
type, sender ID and API key. Credentials stay on the server and are never
exposed to the Flutter client.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| Build fails at `prisma migrate deploy` | `DATABASE_URL` missing/incorrect in Environment, or the database hasn't finished creating — redeploy |
| Deploy fails at `npm ci` | Lockfile out of sync — run `npm install` locally and commit `package-lock.json` |
| Service deploys but health check fails | Check **Logs** — usually an invalid env value (`env.ts` fails fast and prints the offending keys) |
| `Invalid environment configuration` on boot | A required var (`DATABASE_URL`, JWT secrets) is missing or too short (min 16 chars) |
| 401s after changing JWT secrets | All sessions are invalidated — log in again |
| Cold starts feel slow | Free plan sleeping — see limits above |
| Want to run migrations manually | Render shell or local: `npx prisma migrate deploy` with `DATABASE_URL` set |
