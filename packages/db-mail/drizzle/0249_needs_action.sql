-- ACTION (opt-in): one small AI check of each new letter in News and Receipts (and Screened out on its own
-- switch), lifting into the place Action the ones a real sender wrote where something of the person's already
-- failed or is about to stop. Two side tables and one nullable column; no mail table is altered.
--
-- `account_settings.needs_action_at`: when the person turned the check on, NULL for off. Only a
-- letter that ARRIVED after it is ever asked about: no back-scan. The candidate read walks the
-- existing `messages_account_arrival_key_idx`; no index on `messages` is added.
-- `needs_action_letters`: one row per letter judged, the once-only claim (the primary key) and the
-- answer. A child of its letter: `(message_id, account_id)` points onto `messages (id, account_id)`
-- and the row goes with the letter. A lift is `verdict = 'yes'`; it is in Action while its `outcome` is
-- empty or `done` and the letter still stands in `place` (the folder it was lifted from). The outcomes:
-- `done` (Done), `not_action` (Not action, or an exclusion that covers it), `off` (the switch turned off),
-- `moved` (To Ohbox, Move to its own place, any other move). `opened_at` when the lift was (re)opened, so a
-- device that settled an earlier lift shows a reopened one; `resolved_at` the settlement's stamp, the one
-- its Undo names.
-- `needs_action_exclusions`: the senders never checked, by host (and every host under it) or by
-- address, lowercased ASCII. A `learned` row is the address Not action excluded; it names the letter
-- pressed (`learned_by`): that press's Undo removes it and no other.
--
-- LOCK: ADD COLUMN on account_settings is a catalogue change with no rewrite; the tables are new.
-- No backfill: every account starts off, with nothing judged and nothing excluded.
-- DEPLOY ORDER: migration before the app and the worker.
-- ROLLBACK: older processes ignore the column and the tables. Dropping them forgets the answers.
ALTER TABLE "account_settings" ADD COLUMN IF NOT EXISTS "needs_action_at" timestamp with time zone;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "needs_action_letters" (
  "message_id" uuid PRIMARY KEY,
  "account_id" uuid NOT NULL,
  "domain" text NOT NULL,
  "verdict" text NOT NULL,
  "reason" text,
  "deadline" text,
  "outcome" text,
  "place" text,
  "opened_at" timestamp with time zone,
  "attempts" integer DEFAULT 0 NOT NULL,
  "checked_at" timestamp with time zone DEFAULT now() NOT NULL,
  "resolved_at" timestamp with time zone,
  CONSTRAINT "needs_action_letters_verdict_check" CHECK ("verdict" IN ('pending', 'yes', 'no', 'skipped')),
  CONSTRAINT "needs_action_letters_outcome_check" CHECK ("outcome" IS NULL OR "outcome" IN ('done', 'not_action', 'off', 'moved')),
  CONSTRAINT "needs_action_letters_reason_length" CHECK ("reason" IS NULL OR length("reason") <= 200),
  CONSTRAINT "needs_action_letters_deadline_length" CHECK ("deadline" IS NULL OR length("deadline") <= 10),
  CONSTRAINT "needs_action_letters_place_length" CHECK ("place" IS NULL OR length("place") <= 200),
  CONSTRAINT "needs_action_letters_message_account_fk"
    FOREIGN KEY ("message_id", "account_id") REFERENCES "messages" ("id", "account_id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "needs_action_letters_account_domain_idx" ON "needs_action_letters" ("account_id", "domain", "resolved_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "needs_action_exclusions" (
  "account_id" uuid NOT NULL,
  "value" text NOT NULL,
  "learned" boolean DEFAULT false NOT NULL,
  "learned_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "needs_action_exclusions_pk" PRIMARY KEY ("account_id", "value"),
  CONSTRAINT "needs_action_exclusions_value_length" CHECK (length("value") BETWEEN 1 AND 254)
);
