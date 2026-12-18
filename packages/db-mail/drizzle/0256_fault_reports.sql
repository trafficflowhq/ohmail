-- Optional reporting. Leave both stamps unused if the readers are reverted.
ALTER TABLE "account_settings"
  ADD COLUMN IF NOT EXISTS "fault_reports_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "fault_reports_asked_at" timestamp with time zone;
