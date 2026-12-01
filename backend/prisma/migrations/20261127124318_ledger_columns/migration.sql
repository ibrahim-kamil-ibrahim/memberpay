-- AlterTable
ALTER TABLE "members" ADD COLUMN     "credit_minor" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "schedule_occurrences" ADD COLUMN     "penalty_paid_minor" BIGINT NOT NULL DEFAULT 0;
