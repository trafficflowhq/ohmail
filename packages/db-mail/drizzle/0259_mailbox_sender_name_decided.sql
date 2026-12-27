-- When a person last said what name this mailbox sends under, no name being an answer too. NULL: nobody was ever asked
-- (a mailbox from before the question), so a new letter may ask once. A name that is stored always stands without it.
ALTER TABLE "mailboxes" ADD COLUMN IF NOT EXISTS "sender_name_decided_at" timestamp with time zone;
--> statement-breakpoint
-- The name an appointment was made under, as its screen showed it, behind the appointment's own key and mailbox (a line
-- each; an empty third line is no name). The letter leaves under it whatever the mailbox is called by then; one made
-- without it, or by an API that does not know the column, takes the mailbox's name when it goes.
-- While a release replaces them, an older API or worker sends under the mailbox's name as it always did.
ALTER TABLE "drafts" ADD COLUMN IF NOT EXISTS "send_name" text;
