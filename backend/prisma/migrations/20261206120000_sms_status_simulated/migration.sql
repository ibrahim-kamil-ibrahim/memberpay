-- Add SIMULATED: a send recorded by a non-delivering adapter (console).
-- The console adapter writes to logs/sms-outbox.log only, so the row must
-- never look like a real delivery. Additive only — no existing row changes.
ALTER TYPE "SmsStatus" ADD VALUE IF NOT EXISTS 'SIMULATED';
