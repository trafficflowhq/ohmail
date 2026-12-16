-- The migrator sets lock_timeout before the journal. The foreign key briefly takes
-- SHARE ROW EXCLUSIVE on messages. Only the empty citing table is indexed here.
CREATE TABLE IF NOT EXISTS "message_thread_citations" (
  "account_id" uuid NOT NULL,
  "message_id" uuid NOT NULL,
  "cited_id" text NOT NULL,
  "priority" integer NOT NULL,
  CONSTRAINT "message_thread_citations_pk" PRIMARY KEY ("account_id", "cited_id", "message_id"),
  CONSTRAINT "message_thread_citations_length" CHECK (octet_length("cited_id") BETWEEN 1 AND 998),
  CONSTRAINT "message_thread_citations_message_fk"
    FOREIGN KEY ("message_id", "account_id") REFERENCES "messages" ("id", "account_id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "message_thread_citations_order_uq" ON "message_thread_citations" ("message_id", "priority");
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ohmail_api') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "message_thread_citations" TO ohmail_api;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ohmail_worker') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "message_thread_citations" TO ohmail_worker;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ohmail_api_next') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "message_thread_citations" TO ohmail_api_next;
  END IF;
END $$;
