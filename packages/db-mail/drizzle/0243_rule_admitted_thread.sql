ALTER TABLE "rules" ADD COLUMN IF NOT EXISTS "admitted_thread_id" uuid;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_log_account_action_thread_idx" ON "audit_log" ("account_id", "action", ("payload" ->> 'threadId'));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rules_account_admitted_thread_idx" ON "rules" ("account_id", "admitted_thread_id") WHERE "admitted_thread_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "folder_state" ADD COLUMN IF NOT EXISTS "admission_thread_id" uuid;
--> statement-breakpoint
ALTER TABLE "folder_state" ADD COLUMN IF NOT EXISTS "admission_rule_id" uuid;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "folder_state_open_admission_thread_idx" ON "folder_state" ("account_id", "admission_thread_id", "message_id") WHERE "admission_thread_id" IS NOT NULL AND "desired_folder" = 'INBOX' AND "last_set_by" = 'us' AND "decided_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "folder_state_open_admission_rule_idx" ON "folder_state" ("account_id", "admission_rule_id", "message_id") WHERE "admission_rule_id" IS NOT NULL AND "desired_folder" = 'INBOX' AND "last_set_by" = 'us' AND "decided_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_log_account_action_letter_idx" ON "audit_log" ("account_id", "action", ("payload" ->> 'messageId'));
