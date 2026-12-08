-- When a calendar, and a connection's sync pass, last ended, whether it changed anything or not: a provider's notice is
-- spaced from it. Nullable, no default: a change of the catalog alone, no row is rewritten.
ALTER TABLE "cal_connections" ADD COLUMN IF NOT EXISTS "last_read_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cal_calendars" ADD COLUMN IF NOT EXISTS "last_read_at" timestamp with time zone;
