CREATE TABLE "message_thread_citations" (
  "account_id" text NOT NULL,
  "message_id" text NOT NULL REFERENCES "messages" ("id") ON DELETE CASCADE,
  "cited_id" text COLLATE BINARY NOT NULL,
  "priority" integer NOT NULL,
  CONSTRAINT "message_thread_citations_pk" PRIMARY KEY ("account_id", "cited_id", "message_id"),
  CONSTRAINT "message_thread_citations_length" CHECK (length(CAST("cited_id" AS blob)) BETWEEN 1 AND 998)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "message_thread_citations_order_uq" ON "message_thread_citations" ("message_id", "priority");
