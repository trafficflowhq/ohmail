-- 0249_needs_action — the shared entry's twin: the opt-in column and the two side tables. The
-- letter's row goes with its letter; the key is its single-column form, since one account owns a
-- device's store.
ALTER TABLE "account_settings" ADD COLUMN "needs_action_at" integer;
--> statement-breakpoint
CREATE TABLE "needs_action_letters" (
  "message_id" text PRIMARY KEY NOT NULL REFERENCES "messages"("id") ON DELETE CASCADE,
  "account_id" text NOT NULL,
  "domain" text NOT NULL,
  "verdict" text NOT NULL,
  "reason" text,
  "deadline" text,
  "outcome" text,
  "place" text,
  "opened_at" integer,
  "attempts" integer NOT NULL DEFAULT 0,
  "checked_at" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  "resolved_at" integer,
  CONSTRAINT "needs_action_letters_verdict_check" CHECK ("verdict" IN ('pending', 'yes', 'no', 'skipped')),
  CONSTRAINT "needs_action_letters_outcome_check" CHECK ("outcome" IS NULL OR "outcome" IN ('done', 'not_action', 'off', 'moved')),
  CONSTRAINT "needs_action_letters_reason_length" CHECK ("reason" IS NULL OR length("reason") <= 200),
  CONSTRAINT "needs_action_letters_deadline_length" CHECK ("deadline" IS NULL OR length("deadline") <= 10),
  CONSTRAINT "needs_action_letters_place_length" CHECK ("place" IS NULL OR length("place") <= 200)
);
--> statement-breakpoint
CREATE INDEX "needs_action_letters_account_domain_idx" ON "needs_action_letters" ("account_id", "domain", "resolved_at");
--> statement-breakpoint
CREATE TABLE "needs_action_exclusions" (
  "account_id" text NOT NULL,
  "value" text NOT NULL,
  "learned" integer NOT NULL DEFAULT false,
  "learned_by" text,
  "created_at" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  PRIMARY KEY ("account_id", "value"),
  CONSTRAINT "needs_action_exclusions_value_length" CHECK (length("value") BETWEEN 1 AND 254)
);
