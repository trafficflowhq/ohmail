-- The revision of what Google's and Outlook's readers keep of an event (reminders, rooms, a calendar's zone) under which a
-- calendar was last read whole. A calendar read under an older one, or none, is read whole once more, paced by the worker.
-- Nullable, no default: a change of the catalog alone, no row is rewritten.
ALTER TABLE "cal_calendars" ADD COLUMN IF NOT EXISTS "reader_revision" integer;
--> statement-breakpoint
-- A refused whole read waits through a worker restart, even if its delta cursor still works.
ALTER TABLE "cal_calendars" ADD COLUMN IF NOT EXISTS "whole_read_wait" jsonb;
