ALTER TABLE worker_heartbeats ADD COLUMN stopping_at timestamptz;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ohmail_admin') THEN
    GRANT SELECT (stopping_at) ON TABLE worker_heartbeats TO ohmail_admin;
  END IF;
END $$;
