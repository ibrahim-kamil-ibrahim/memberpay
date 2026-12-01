-- MembaPay — database level integrity guarantees
-- Applied after the initial schema migration.

-- ---------------------------------------------------------------------------
-- 1. Single administrator policy — enforced by PostgreSQL itself, not by the
--    API or the Flutter UI. A second administrator row can never exist.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION enforce_single_admin()
RETURNS trigger AS $$
DECLARE
  existing uuid;
BEGIN
  SELECT id INTO existing FROM admins LIMIT 1;
  IF existing IS NOT NULL AND existing <> NEW.id THEN
    RAISE EXCEPTION 'single-admin policy violation: only one administrator account is allowed';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_enforce_single_admin ON admins;
CREATE TRIGGER trg_enforce_single_admin
  BEFORE INSERT ON admins
  FOR EACH ROW EXECUTE FUNCTION enforce_single_admin();

-- Belt and braces: only one row can ever exist, whatever the code does.
CREATE UNIQUE INDEX IF NOT EXISTS admins_single_row_idx ON admins ((true));

-- ---------------------------------------------------------------------------
-- 2. Human readable numbering sequences
-- ---------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS member_number_seq START 1;
CREATE SEQUENCE IF NOT EXISTS receipt_number_seq START 1;

-- ---------------------------------------------------------------------------
-- 3. Financial invariants — money columns are BIGINT minor units (1/100 Birr)
--    and must never be negative. No floating point is used anywhere.
-- ---------------------------------------------------------------------------
ALTER TABLE members             ADD CONSTRAINT chk_member_default_amount CHECK (default_amount_minor >= 0);
ALTER TABLE payment_schedules   ADD CONSTRAINT chk_schedule_amount       CHECK (amount_minor >= 0);
ALTER TABLE schedule_occurrences ADD CONSTRAINT chk_occurrence_amount    CHECK (amount_minor >= 0);
ALTER TABLE schedule_occurrences ADD CONSTRAINT chk_occurrence_paid      CHECK (paid_minor >= 0);
ALTER TABLE schedule_occurrences ADD CONSTRAINT chk_occurrence_penalty  CHECK (penalty_minor >= 0 AND waived_minor <= penalty_minor);
ALTER TABLE payments            ADD CONSTRAINT chk_payment_amount        CHECK (amount_minor > 0);
ALTER TABLE penalties           ADD CONSTRAINT chk_penalty_amount        CHECK (amount_minor >= 0 AND waived_minor >= 0 AND waived_minor <= amount_minor);
ALTER TABLE payment_receipts    ADD CONSTRAINT chk_receipt_amount        CHECK (amount_minor > 0);

-- A payment cannot be back-dated more than one day.
ALTER TABLE payments ADD CONSTRAINT chk_no_future_payment
  CHECK (payment_date <= ((now() AT TIME ZONE 'Africa/Addis_Ababa')::date + 1));

-- ---------------------------------------------------------------------------
-- 4. Automatic updated_at maintenance (works for raw SQL as well as Prisma)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'admins','members','payment_schedules','schedule_occurrences','payments',
    'penalty_rules','penalties','sms_templates','sms_logs','notification_jobs',
    'settings','audit_logs'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_set_updated_at ON %I', t);
    EXECUTE format(
      'CREATE TRIGGER trg_set_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
      t
    );
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 5. Default SMS templates (English + Afaan Oromoo)
-- ---------------------------------------------------------------------------
INSERT INTO sms_templates (id, key, name, language, message_type, body, enabled, description, created_at, updated_at)
VALUES
  (gen_random_uuid(), 'due_reminder', 'Payment due reminder', 'en', 'DUE_REMINDER',
   'Hello {member_name}, your payment of {amount} ETB is due on {due_date}. Please pay on time. Thank you.',
   true, 'Sent before a payment is due', now(), now()),
  (gen_random_uuid(), 'due_reminder', 'Xiqqee kaffaltii', 'om', 'DUE_REMINDER',
   'Akkam jirtu {member_name}? Kaffaltiin keessan {amount} Birr guyyaa {due_date} irratti kaffalamuu qaba. Maaloo yeroo isaa keessatti kaffalaa. Galatoomaa.',
   true, 'Sent before a payment is due', now(), now()),
  (gen_random_uuid(), 'due_today', 'Due today reminder', 'en', 'DUE_TODAY',
   'Hello {member_name}, your payment of {amount} ETB is due today ({due_date}). Please pay today. Thank you.',
   true, 'Sent on the due date', now(), now()),
  (gen_random_uuid(),('due_today'), 'Kaffaltii har''aa', 'om', 'DUE_TODAY',
   'Akkam jirtu {member_name}? Kaffaltiin keessan {amount} Birr har''aa ({due_date}) dha. Maaloo har''aa kaffalaa. Galatoomaa.',
   true, 'Sent on the due date', now(), now()),
  (gen_random_uuid(), 'overdue', 'Overdue notice', 'en', 'OVERDUE',
   'Hello {member_name}, your payment was not paid on time. Penalty {penalty_amount} ETB has been added. Outstanding balance {outstanding_amount} ETB. Please pay.',
   true, 'Sent when a payment becomes overdue', now(), now()),
  (gen_random_uuid(), 'overdue', 'Kaffaltii darbane', 'om', 'OVERDUE',
   'Akkam jirtu {member_name}? Kaffaltiin keessan yeroo isaa keessatti hin kaffalamne. Adabbiin {penalty_amount} Birr dabalameera. Waliigala kaffaltii hafee {outstanding_amount} Birr dha. Maaloo kaffalaa.',
   true, 'Sent when a payment becomes overdue', now(), now()),
  (gen_random_uuid(), 'penalty', 'Penalty notice', 'en', 'PENALTY',
   'Hello {member_name}, a penalty of {penalty_amount} ETB has been applied to your account. Outstanding balance {outstanding_amount} ETB.',
   true, 'Sent when a penalty is recorded', now(), now()),
  (gen_random_uuid(), 'penalty', 'Dabarsa adabbaa', 'om', 'PENALTY',
   'Akkam jirtu {member_name}? Adabbiin {penalty_amount} Birr herrega keessatti dabalameera. Waliigala kaffaltii hafee {outstanding_amount} Birr dha.',
   true, 'Sent when a penalty is recorded', now(), now()),
  (gen_random_uuid(), 'payment_confirmation', 'Payment confirmation', 'en', 'PAYMENT_CONFIRMATION',
   'Hello {member_name}, we received {amount} ETB. Receipt {receipt_number}. Thank you.',
   true, 'Sent after the administrator records a payment', now(), now()),
  (gen_random_uuid(), 'payment_confirmation', 'Ergamaa kaffaltii', 'om', 'PAYMENT_CONFIRMATION',
   'Akkam jirtu {member_name}? {amount} Birr adoochii gahe. Fiyaayalessa {receipt_number}. Galatoomaa.',
   true, 'Sent after the administrator records a payment', now(), now()),
  (gen_random_uuid(), 'balance_update', 'Balance update', 'en', 'BALANCE_UPDATE',
   'Hello {member_name}, your outstanding balance is {outstanding_amount} ETB.',
   true, 'Sent when the outstanding balance changes', now(), now()),
  (gen_random_uuid(), 'balance_update', 'Haasaba hafee', 'om', 'BALANCE_UPDATE',
   'Akkam jirtu {member_name}? Waliigala kaffaltii hafee {outstanding_amount} Birr dha.',
   true, 'Sent when the outstanding balance changes', now(), now()),
  (gen_random_uuid(), 'schedule_change', 'Schedule change', 'en', 'SCHEDULE_CHANGE',
   'Hello {member_name}, your payment schedule was updated. Next payment {amount} ETB on {due_date}.',
   true, 'Sent when the administrator changes a schedule', now(), now()),
  (gen_random_uuid(), 'schedule_change', 'Jijiramaa sagalaa', 'om', 'SCHEDULE_CHANGE',
   'Akkam jirtu {member_name}? Saghala kaffaltii keessan hirameera. Kaffaltii itti aanu {amount} Birr {due_date} dha.',
   true, 'Sent when the administrator changes a schedule', now(), now())
ON CONFLICT (key, language) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 6. Default penalty rule (10 ETB per overdue day) and application settings
-- ---------------------------------------------------------------------------
INSERT INTO penalty_rules (
  id, name, method, enabled, is_default, grace_period_days, max_penalty_minor,
  frequency, params, effective_from, version, notes, created_at, updated_at
)
SELECT gen_random_uuid(), 'Default daily penalty', 'FIXED_DAILY', true, true, 1, NULL,
       'DAILY', jsonb_build_object('dailyAmountMinor', 1000), now(), 1,
       '10 ETB for every overdue day after a 1 day grace period', now(), now()
WHERE NOT EXISTS (SELECT 1 FROM penalty_rules WHERE is_default = true);

INSERT INTO settings (key, value, description, created_at, updated_at)
VALUES
  ('general', jsonb_build_object(
      'appName', 'MembaPay',
      'timezone', 'Africa/Addis_Ababa',
      'currency', 'ETB',
      'currencySymbol', 'Birr',
      'language', 'om',
      'memberNumberPrefix', 'MBP'
   ), 'General application settings', now(), now()),
  ('sms_provider', jsonb_build_object(
      'provider', 'console',
      'name', 'Local console adapter',
      'apiKey', '',
      'apiSecret', '',
      'senderId', '',
      'endpoint', '',
      'authType', 'bearer',
      'timeoutMs', 15000,
      'maxRetries', 3,
      'retryBackoffSeconds', 30,
      'encoding', 'auto'
   ), 'SMS gateway configuration. Provider credentials are stored server-side only.', now(), now()),
  ('reminders', jsonb_build_object(
      'enabled', true,
      'dueReminderDaysBefore', ARRAY[2,1]::int[],
      'dueTodayReminder', true,
      'overdueReminderEnabled', true,
      'overdueReminderDaysAfter', ARRAY[1,3,7]::int[],
      'penaltyNotificationEnabled', true,
      'confirmationSmsEnabled', true,
      'scheduleChangeSmsEnabled', false,
      'quietHoursStart', 21,
      'quietHoursEnd', 7
   ), 'Automatic SMS reminder configuration', now(), now()),
  ('penalties', jsonb_build_object(
      'enabled', true
   ), 'Global penalty switch (the rule itself lives in penalty_rules)', now(), now()),
  ('payments', jsonb_build_object(
      'overpaymentPolicy', 'credit',
      'allowPartialPayments', true,
      'receiptPrefix', 'RCP'
   ), 'Payment recording policy', now(), now()),
  ('security', jsonb_build_object(
      'biometricLockDefault', false,
      'sessionTimeoutMinutes', 30
   ), 'Security settings', now(), now())
ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 7. Backup/restore helper function
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION database_info()
RETURNS TABLE (name text, size_bytes bigint, tables bigint) AS $$
  SELECT current_database()::text,
         pg_database_size(current_database()),
         (SELECT count(*)::bigint FROM information_schema.tables
          WHERE table_schema = 'public' AND table_type = 'BASE TABLE');
$$ LANGUAGE sql STABLE;
