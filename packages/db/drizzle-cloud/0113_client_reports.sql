-- Hourly totals only. Each dimension is a closed word or a release number.
-- No content, identifiers, client clock, free text or request metadata.
-- The worker deletes buckets older than 35 days. Migrate before the API and
-- worker. To roll back, disable reporting, revert both readers, then drop
-- client_reports. Consent timestamps may stay unused.
CREATE TABLE IF NOT EXISTS "client_reports" (
  "bucket" timestamp with time zone NOT NULL,
  "app" text NOT NULL,
  "surface" text NOT NULL,
  "os" text NOT NULL,
  "version" text NOT NULL,
  "lang" text NOT NULL,
  "kind" text NOT NULL,
  "code" text NOT NULL,
  "screen" text NOT NULL,
  "timing" text NOT NULL,
  "count" integer NOT NULL,
  CONSTRAINT "client_reports_app" CHECK (app in ('ohmail', 'ohcal')),
  CONSTRAINT "client_reports_surface" CHECK (surface in ('web', 'desktop', 'ios', 'android')),
  CONSTRAINT "client_reports_os" CHECK (os in ('linux', 'macos', 'windows', 'ios', 'android', 'other')),
  CONSTRAINT "client_reports_version" CHECK (version ~ '^[0-9]{1,4}[.][0-9]{1,4}[.][0-9]{1,4}$'),
  CONSTRAINT "client_reports_lang" CHECK (lang in ('en', 'de')),
  CONSTRAINT "client_reports_kind" CHECK (kind in ('start', 'start_failed', 'error', 'action_failed', 'stuck', 'layout')),
  CONSTRAINT "client_reports_code" CHECK ((kind = 'start' and code in ('cold', 'warm', 'resume')) or
    (kind = 'start_failed' and code in ('chunk', 'engine', 'bridge', 'store', 'session', 'unknown')) or
    (kind = 'error' and code in ('TypeError', 'RangeError', 'SyntaxError', 'ChunkLoadError', 'AbortError', 'QuotaExceededError', 'SecurityError', 'NetworkError', 'Error', 'other')) or
    (kind = 'action_failed' and code in ('send', 'archive', 'move', 'trash', 'open_letter', 'search', 'pull', 'attach', 'screener_decide', 'draft_save', 'draft_conflict', 'cal_save', 'cal_delete', 'cal_refused', 'settings_save')) or
    (kind = 'stuck' and code in ('pending_old', 'activity_60s', 'count_mismatch', 'cursor_reset', 'open_timeout', 'switch_timeout', 'outbox_old')) or
    (kind = 'layout' and code in ('primary_hidden', 'row_overflow'))),
  CONSTRAINT "client_reports_screen" CHECK (screen in ('ohbox', 'folder', 'reader', 'composer', 'screener', 'needs_action', 'search', 'calendar_agenda', 'calendar_grid', 'event_form', 'settings', 'onboarding', 'other')),
  CONSTRAINT "client_reports_timing" CHECK (timing in ('lt250', 'lt500', 'lt1s', 'lt2s', 'lt5s', 'lt10s', 'gte10s', '')),
  CONSTRAINT "client_reports_count" CHECK (count >= 1),
  CONSTRAINT "client_reports_pk" PRIMARY KEY (bucket, app, surface, os, version, lang, kind, code, screen, timing)
);
