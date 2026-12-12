-- Older sends use the hold recorded on the draft. Older services ignore both columns.
ALTER TABLE "outbound_sends" ADD COLUMN "held_at" integer;
--> statement-breakpoint
ALTER TABLE "outbound_sends" ADD COLUMN "rechecked_at" integer;
