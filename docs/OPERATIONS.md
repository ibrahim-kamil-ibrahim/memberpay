# MembaPay operations

## Backups

Two layers are recommended:

1. **Render managed backups** — Render Postgres automatically creates daily
   backups for paid plans (see the Render dashboard → database → Backups).
   Free-plan databases expire; upgrade to a paid plan for anything long-lived.
   Keep the platform backups as the off-site copy.
2. **`pg_dump` snapshots** — run the bundled script from `backend/`:

   ```bash
   npm run backup
   ```

   This writes a timestamped, gzip-compressed file to `backend/backups/`
   (`membapay-<timestamp>.sql.gz`). If `BACKUP_PASSPHRASE` is set, the file is
   additionally encrypted with AES-256-GCM (`...sql.gz.enc`) — keep the
   passphrase in your secret manager, never in the repo. The newest
   `BACKUP_KEEP` files are retained (default `14`); older ones are deleted.

   Required tooling: `pg_dump` and `psql` on `PATH`. The script never prints
   `DATABASE_URL` or any other secret. `backups/` is git-ignored.

## Restore

**The restore script refuses to run unless BOTH an explicit target database
name AND `--confirm` are supplied. It never silently uses `DATABASE_URL` as
the target.** Credentials/host come from `DATABASE_URL`, but the database name
is always taken from `--db`.

```bash
# plain backup
npx tsx src/scripts/restore.ts --db membapay_restore_test \
  --file backups/membapay-2026-12-16T10-00-00-000Z.sql.gz --confirm

# encrypted backup (BACKUP_PASSPHRASE must be set in the environment)
npx tsx src/scripts/restore.ts --db membapay_restore_test \
  --file backups/membapay-2026-12-16T10-00-00-000Z.sql.gz.enc --confirm
```

Without `--db` and `--confirm`, the script exits with code 2 and makes no
changes. It prints only the target host and database name — never the URL.

## Testing a restore on a scratch database

1. Create a scratch database on the same local Postgres instance, e.g.
   `membapay_restore_test`. Never restore into the live database to test.
2. Run the restore command above with `--db membapay_restore_test`.
3. Point a temporary `DATABASE_URL` at the scratch DB and run
   `npx prisma migrate status` (should report "up to date") and spot-check
   row counts (`members`, `payments`, `sms_logs`).
4. Drop the scratch database when done.

## Recommended schedule

- Daily `npm run backup` (cron / Render cron job / scheduled task), with
  `BACKUP_KEEP=14` for two weeks of local snapshots.
- Keep Render's managed backups for the same period (or longer if policy
  requires).
- Test one restore per month on a scratch DB.
- After any restore test, record the date and result in this document's
  change log.

## Monitoring

- `GET /api/v1/healthz` — DB check plus an SMS provider summary
  (`smsProvider.consecutiveFailures`, `threshold`). No tokens or provider
  errors are exposed.
- `GET /api/v1/admin/dead-letter-jobs` — authenticated; failed-job count and
  the last 50 failed `notification_jobs` (payloads are excluded and error
  text is scrubbed). Also exposed as `failedJobs` in `GET /api/v1/sms/stats`.
- Error tracking is **opt-in**: set `SENTRY_DSN` to enable it; with no DSN the
  integration is a no-op. Authorization headers, tokens and phone numbers are
  scrubbed from every event before it leaves the process.

## Change log

| Date | Action | Result |
|------|--------|--------|
| 2026-12-16 | Initial operations guide | — |
