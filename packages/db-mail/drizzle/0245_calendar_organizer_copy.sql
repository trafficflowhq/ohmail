ALTER TABLE "cal_events" ADD COLUMN IF NOT EXISTS "calendar_organizer" boolean NOT NULL DEFAULT false;
