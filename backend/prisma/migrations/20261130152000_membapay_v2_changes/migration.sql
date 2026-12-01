-- MembaPay v2 incremental migration (non-destructive)
-- 1. Member: nullable default_amount_minor + preferred_language (default 'om')
ALTER TABLE members
  ALTER COLUMN default_amount_minor DROP NOT NULL,
  ALTER COLUMN default_amount_minor DROP DEFAULT;

ALTER TABLE members
  ADD COLUMN IF NOT EXISTS preferred_language TEXT NOT NULL DEFAULT 'om';

-- 2. PaymentSchedule: interval_months (default 1, supports 1, 4, 6 months)
ALTER TABLE payment_schedules
  ADD COLUMN IF NOT EXISTS interval_months INTEGER NOT NULL DEFAULT 1;

-- 3. ScheduleOccurrence: due-date prompt overdue flag, grace extension, reminder count
ALTER TABLE schedule_occurrences
  ADD COLUMN IF NOT EXISTS marked_overdue_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS grace_until DATE,
  ADD COLUMN IF NOT EXISTS grace_reason TEXT,
  ADD COLUMN IF NOT EXISTS grace_paused_days INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reminder_count INTEGER NOT NULL DEFAULT 0;

