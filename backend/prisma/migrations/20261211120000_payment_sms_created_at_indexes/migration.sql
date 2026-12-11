-- CreateIndex
-- Dashboard "recent payments"/"recent SMS" and GET /sms/logs sort by
-- created_at DESC with no other filter; without a plain created_at index
-- Postgres had to sort the whole table.
CREATE INDEX "payments_created_at_idx" ON "payments"("created_at");

-- CreateIndex
CREATE INDEX "sms_logs_created_at_idx" ON "sms_logs"("created_at");
