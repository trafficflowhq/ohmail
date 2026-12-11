-- 0250_needs_action_matter — the shared entry's twin: the Screened out switch, the matter key, and the
-- signature as read at intake, added beside 0249.
ALTER TABLE "account_settings" ADD COLUMN "needs_action_screened_at" integer;
--> statement-breakpoint
ALTER TABLE "needs_action_letters" ADD COLUMN "matter" text
  CONSTRAINT "needs_action_letters_matter_length" CHECK ("matter" IS NULL OR length("matter") <= 400);
--> statement-breakpoint
ALTER TABLE "needs_action_letters" ADD COLUMN "signature" text
  CONSTRAINT "needs_action_letters_signature_length" CHECK ("signature" IS NULL OR length("signature") <= 2000);
--> statement-breakpoint
CREATE INDEX "needs_action_letters_account_matter_idx" ON "needs_action_letters" ("account_id", "matter");
