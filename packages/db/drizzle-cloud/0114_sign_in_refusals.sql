-- WHEN A MAILBOX'S SIGN-IN WAS REFUSED, AND WHAT ITS PERSON WAS TOLD (cloud 0114). One new table; no existing
-- table changes.
--
-- mailbox_sign_in_refusals: one row per mailbox and refusal. `first_refused_at` and `last_refused_at` are the
-- times of the provider's refused tries themselves, written by the worker as it makes them; the lifecycle pass
-- adds a refusal that no worker noted, from the mailbox's own row. `mailed_at` is when the first mail named the
-- mailbox, `reminded_at` when the reminder did, both written before that mail goes out. A completed sync ends
-- the row (`ended_at`); the pass forgets it three days later. Two ids and five instants: no address, no word a
-- mail server or a person wrote.
--
-- CLOUD, not mail: only the hosted service mails about it and watches it. `deleteAccount` deletes the rows
-- (`accounts` survives erasure, so the CASCADE never fires). The staff role reads the table for the operators'
-- alert (granted below, 0054's lesson).
--
-- LOCK-WAIT: none on a populated table. The foreign key takes SHARE ROW EXCLUSIVE on `accounts` until the cloud
-- pass commits: a sign-up or an erasure stamp waits that long.
-- DEPLOY ORDER: migration, then the API and the worker straight after. Until the API is deployed, an old API's
-- cold start reads the new grant as an excess and refuses the staff handle (closed: the console and the API's
-- alert arm answer 503). An API ahead of the migration answers /health 503 schema_incomplete; a worker ahead of
-- it logs each try it could not note and goes on syncing.
-- ROLLBACK: the API and the worker first, then DROP TABLE. Until it is dropped, the previous API refuses the staff
-- handle in the same way on each cold start: its console and its alert arm answer 503.

CREATE TABLE IF NOT EXISTS "mailbox_sign_in_refusals" (
  "account_id" uuid NOT NULL REFERENCES "accounts"("id") ON DELETE CASCADE,
  "mailbox_id" uuid NOT NULL,
  "first_refused_at" timestamp with time zone NOT NULL,
  "last_refused_at" timestamp with time zone NOT NULL,
  "mailed_at" timestamp with time zone,
  "reminded_at" timestamp with time zone,
  "ended_at" timestamp with time zone,
  CONSTRAINT "mailbox_sign_in_refusals_pk" PRIMARY KEY ("account_id", "mailbox_id", "first_refused_at"),
  CONSTRAINT "mailbox_sign_in_refusals_in_order" CHECK ("last_refused_at" >= "first_refused_at"),
  CONSTRAINT "mailbox_sign_in_refusals_reminded_after" CHECK ("reminded_at" IS NULL OR "mailed_at" IS NOT NULL)
);
--> statement-breakpoint

-- One refusal of a mailbox stands at a time: the worker's note and the pass's meet on this key.
CREATE UNIQUE INDEX IF NOT EXISTS "mailbox_sign_in_refusals_standing" ON "mailbox_sign_in_refusals" ("mailbox_id")
  WHERE "ended_at" IS NULL;
--> statement-breakpoint

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ohmail_admin') THEN
    REVOKE ALL ON TABLE "mailbox_sign_in_refusals" FROM ohmail_admin;
    GRANT SELECT (account_id, mailbox_id, first_refused_at, last_refused_at, ended_at)
      ON TABLE "mailbox_sign_in_refusals" TO ohmail_admin;
  END IF;
END $$;
