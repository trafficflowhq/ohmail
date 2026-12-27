-- WHAT A PROVIDER'S CONSENT WAS ASKED FOR (cloud 0115). `mailbox_oauth_ceremonies` gains two ids: the mailbox
-- whose form started the sign-in, and the session that did. Its finish compares both: a mailbox removed meanwhile
-- is not brought back, and a consent does not outlive the session that asked for it. Both are null for a flow that
-- does not state them; Google's finish refuses a row without a session, and the person starts again.
--
-- No foreign key: a ceremony lives an hour, and neither id has to exist by then. That is what the finish asks.
--
-- LOCK-WAIT: a brief ACCESS EXCLUSIVE on `mailbox_oauth_ceremonies` for the two nullable columns; no row is
-- rewritten, and the table holds the last hour's sign-ins.
-- DEPLOY ORDER: migration, then API. The release before writes neither column and runs beside it; a Google sign-in
-- it started and the new API finishes, within ten minutes, is refused with the word to start again.
-- ROLLBACK: the API first, then DROP both columns.

ALTER TABLE "mailbox_oauth_ceremonies" ADD COLUMN IF NOT EXISTS "mailbox_id" uuid;
--> statement-breakpoint

ALTER TABLE "mailbox_oauth_ceremonies" ADD COLUMN IF NOT EXISTS "session_id" uuid;
