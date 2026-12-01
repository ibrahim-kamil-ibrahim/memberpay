# MembaPay — Member Management, Payment Scheduling, Penalty & SMS Reminder System

MembaPay is an administrator-controlled member management and payment collection platform with PostgreSQL persistence, Express + TypeScript REST APIs, a persistent background job scheduler, configurable penalty rules, provider-independent SMS delivery, and a Flutter Material 3 mobile application (English + Afaan Oromoo).

## Architecture
- `backend/`: Node.js, Express, TypeScript, Prisma ORM, PostgreSQL, optional BullMQ/Redis, PDFKit & ExcelJS exports, Swagger/OpenAPI (`/api/docs`).
- `mobile/`: Flutter 3.x, BLoC/Cubit, GoRouter, Dio, GetIt, `flutter_secure_storage`, `local_auth`, Material 3 UI.
- `docker-compose.yml`: PostgreSQL, Redis, API server, and standalone background worker.

## Windows Development Setup

### 1. Backend
```powershell
cd backend
cp .env.example .env
npm install
npx prisma migrate deploy
npx prisma db seed
npm run setup-admin
npm run build
npm run dev
```
API docs are available at `http://localhost:4000/api/docs`.

### 2. Mobile (Flutter)
```powershell
cd mobile
flutter pub get
flutter run --dart-define=API_BASE_URL=http://10.0.2.2:4000/api/v1
```
For a physical Android device on your LAN, replace `10.0.2.2` with your PC's local IP address.

## Android APK Build
```powershell
cd mobile
flutter build apk --release --dart-define=API_BASE_URL=https://api.yourdomain.com/api/v1
```
Output APK: `mobile/build/app/outputs/flutter-apk/app-release.apk`.

## Production Deployment (Docker Compose)
1. Copy `backend/.env.example` to `backend/.env` and replace `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, and `SETUP_TOKEN`.
2. Start services:
   ```bash
   docker compose up -d --build
   ```
3. Run seed & initial admin setup:
   ```bash
   docker compose exec api npx prisma db seed
   docker compose exec api node dist/scripts/setupAdmin.js
   ```
4. Place Nginx or Caddy in front of port `4000` for HTTPS termination.
5. Database backups: run `npm run backup` (uses `pg_dump`).

## Deploy to Render (hosted, no Docker)
The repo root contains a `render.yaml` Blueprint that provisions the API web
service plus a managed PostgreSQL database:

1. Render Dashboard → **New → Blueprint** → select this repo → **Apply**.
2. Copy `SETUP_TOKEN` from the service's Environment tab and create the first
   admin via `POST /api/v1/auth/setup` (see guide).
3. Health check: `https://membapay-api.onrender.com/api/v1/healthz`.

Full walkthrough, environment variable reference, free-plan limits and
troubleshooting: [`docs/RENDER_DEPLOY.md`](docs/RENDER_DEPLOY.md).

## SMS Provider Configuration
By default, MembaPay uses `ConsoleSmsAdapter` (logs messages to `sms_logs` without live carrier delivery). To enable live SMS delivery, configure your Ethiopian or HTTP SMS gateway endpoint, auth type, sender ID, and API key in **Settings -> SMS Provider Configuration** (credentials remain on the backend only).

