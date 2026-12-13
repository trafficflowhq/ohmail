-- Older sends use the hold recorded on the draft. Older services ignore both columns.
ALTER TABLE "outbound_sends" ADD COLUMN IF NOT EXISTS "held_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "outbound_sends" ADD COLUMN IF NOT EXISTS "rechecked_at" timestamp with time zone;
