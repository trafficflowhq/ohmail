ALTER TABLE "mailboxes" ADD COLUMN "sender_name_decided_at" integer;
--> statement-breakpoint
ALTER TABLE "drafts" ADD COLUMN "send_name" text;
