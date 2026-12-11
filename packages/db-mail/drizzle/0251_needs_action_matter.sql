-- NEEDS ACTION, second entry: what 0250 did not hold, added beside it rather than inside it, so a store
-- that already applied 0250 gains it too.
--
-- `account_settings.needs_action_screened_at`: "Also check Screened out", NULL (the default) for off. Off, a
-- letter in Screened out is never asked about or claimed; on, only one that arrived after it is.
-- `needs_action_letters.matter`: the sender key and the subject as written (case and spacing aside, a reply
-- prefix dropped). While a lift of the same matter stands, a repeat is not asked about again
-- (`needs_action_letters_account_matter_idx`); once it is settled, the repeat is asked.
-- `needs_action_letters.signature`: the sender's DKIM signature as read at intake, before any key lookup, for
-- a letter whose provider said nothing: the Needs action pass looks the key up within its own allowance,
-- uses the answer for its own question only, and clears this. Never trust for any other reader.
--
-- LOCK: ADD COLUMN without a default is a catalogue change with no rewrite; the index is on a table only
-- this feature writes. No backfill. DEPLOY ORDER: migration before the app and the worker.
-- ROLLBACK: older processes ignore the columns.
ALTER TABLE "account_settings" ADD COLUMN IF NOT EXISTS "needs_action_screened_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "needs_action_letters" ADD COLUMN IF NOT EXISTS "matter" text
  CONSTRAINT "needs_action_letters_matter_length" CHECK ("matter" IS NULL OR length("matter") <= 400);
--> statement-breakpoint
ALTER TABLE "needs_action_letters" ADD COLUMN IF NOT EXISTS "signature" text
  CONSTRAINT "needs_action_letters_signature_length" CHECK ("signature" IS NULL OR length("signature") <= 2000);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "needs_action_letters_account_matter_idx" ON "needs_action_letters" ("account_id", "matter");
