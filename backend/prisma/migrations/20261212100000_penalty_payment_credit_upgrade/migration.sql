-- Phase 1-3 upgrade: flexible penalty rules, payment typing/reversal,
-- payment allocations and the member credit ledger.
--
-- Additive only: two new enum types, one new enum value, nullable/defaulted
-- columns, two new tables. No existing row is deleted or overwritten. The
-- only UPDATE is a best-effort backfill that classifies rows the old
-- apply-credit path created (they are credit applications, not cash).

-- 1. New enums --------------------------------------------------------------
CREATE TYPE "PaymentType" AS ENUM ('FULL', 'PARTIAL', 'ADVANCE', 'OVERPAYMENT', 'CREDIT_APPLIED');
CREATE TYPE "CreditMovementType" AS ENUM ('RECEIVED', 'ALLOCATED', 'REFUNDED');
ALTER TYPE "SmsType" ADD VALUE IF NOT EXISTS 'ADVANCE_CONFIRMATION';

-- 2. payments: classification, custom method label, reversal columns --------
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "type" "PaymentType";
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "method_custom" TEXT;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "transaction_reference" TEXT;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "reversed_at" TIMESTAMP(3);
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "reversal_reason" TEXT;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "reversed_by_id" UUID;
ALTER TABLE "payments" ADD CONSTRAINT "payments_reversed_by_id_fkey" FOREIGN KEY ("reversed_by_id") REFERENCES "admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: rows the old apply-credit path created (identified by its own
-- method + note marker) are credit applications, not cash received. Marking
-- them CREDIT_APPLIED stops reports from counting that money twice.
UPDATE "payments"
   SET "type" = 'CREDIT_APPLIED'
 WHERE "type" IS NULL
   AND "method" = 'OTHER'
   AND "notes" = 'Credit balance applied';

-- 3. penalty_rules: soft delete (archival) + usage counter -----------------
ALTER TABLE "penalty_rules" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMP(3);
ALTER TABLE "penalty_rules" ADD COLUMN IF NOT EXISTS "usage_count" INTEGER NOT NULL DEFAULT 0;

-- Backfill usage counters from penalties that already exist (idempotent).
UPDATE "penalty_rules" r
   SET "usage_count" = (SELECT COUNT(*) FROM "penalties" p WHERE p."rule_id" = r."id");

-- 4. payment_schedules: optional per-schedule penalty rule override --------
ALTER TABLE "payment_schedules" ADD COLUMN IF NOT EXISTS "penalty_rule_id" UUID;
ALTER TABLE "payment_schedules" ADD CONSTRAINT "payment_schedules_penalty_rule_id_fkey" FOREIGN KEY ("penalty_rule_id") REFERENCES "penalty_rules"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX IF NOT EXISTS "payment_schedules_penalty_rule_id_idx" ON "payment_schedules"("penalty_rule_id");

-- 5. payment_allocations: explicit split of each payment across occurrences -
CREATE TABLE IF NOT EXISTS "payment_allocations" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "occurrence_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "principal_minor" BIGINT NOT NULL,
    "penalty_minor" BIGINT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversed_at" TIMESTAMP(3),
    CONSTRAINT "payment_allocations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "payment_allocations_payment_id_occurrence_id_key" ON "payment_allocations"("payment_id", "occurrence_id");
CREATE INDEX IF NOT EXISTS "payment_allocations_occurrence_id_idx" ON "payment_allocations"("occurrence_id");
CREATE INDEX IF NOT EXISTS "payment_allocations_payment_id_idx" ON "payment_allocations"("payment_id");
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_occurrence_id_fkey" FOREIGN KEY ("occurrence_id") REFERENCES "schedule_occurrences"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 6. credit_ledger: append-only record of every member credit movement ------
CREATE TABLE IF NOT EXISTS "credit_ledger" (
    "id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "type" "CreditMovementType" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "balance_after_minor" BIGINT NOT NULL,
    "payment_id" UUID,
    "occurrence_id" UUID,
    "note" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "credit_ledger_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "credit_ledger_member_id_created_at_idx" ON "credit_ledger"("member_id", "created_at");
CREATE INDEX IF NOT EXISTS "credit_ledger_payment_id_idx" ON "credit_ledger"("payment_id");
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_occurrence_id_fkey" FOREIGN KEY ("occurrence_id") REFERENCES "schedule_occurrences"("id") ON DELETE SET NULL ON UPDATE CASCADE;
