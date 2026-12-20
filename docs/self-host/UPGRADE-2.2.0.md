# Upgrading to 2.2.0

Follow the [usual update steps](VPS.md#10-updates). The API applies migrations
through mail `0256` and cloud `0113` automatically. Wait for the API to be
healthy before changing any settings. All the settings below are off by default.
You can leave them unset.

## Turning settings on

Edit `.env` in `deploy/selfhost`. After each change, recreate the affected
service with `docker compose up -d --no-deps --wait organizer` for the worker
or `docker compose up -d --no-deps --wait api` for the API. A restart alone
does not pick up changes to `.env`.

1. Set `TF_WORKER_METER=1` on the worker to count database statements, IMAP
   commands and worker activity in memory. Keep it on while testing calendar saves.
2. Set `TF_CLIENT_REPORTS=1` on the API to ask people on the web and desktop
   whether to send fault reports to your server. Each account chooses separately.
   Add `TF_CLIENT_REPORTS_PHONES=1` on the API only to offer the same choice
   on phones and clients that do not identify their platform.
3. Set `OHCAL_PROVIDER_FIXES=caldav` to keep default reminders for all-day and
   timed events separate on CalDAV, including iCloud. Recreate every worker
   **before the API**. Check that a full sync finishes and watch for failed
   saves or duplicate events for 24 hours before the next step.
4. Set `OHCAL_CAPABILITIES=caldav` on the API so apps can offer supported
   options such as call links and multiple reminders on writable calendars.
5. Set `OHCAL_SAVE_LANE=shadow` on the worker to log how it would
   schedule saves without changing how events save. Compare the save and read
   counts in `calendar_lane_shadow` with actual calendar activity for a day.
   If they agree, set `OHCAL_SAVE_LANE=1` on a single worker and recreate it
   so calendar saves can run separately from imports.

## Turning settings off

Remove the setting from `.env` and recreate the service as above.

- Remove `OHCAL_SAVE_LANE` from the worker before removing `TF_WORKER_METER`.
  If you enabled [aggregate cost logs](README.md#measure-mailbox-sync-costs),
  remove `TF_WORKER_COST_LOG_MS` from the worker before the meter too.
- Remove `OHCAL_CAPABILITIES` from the API first. Let clients complete a sync
  and wait for pending writes to finish. Only then remove `OHCAL_PROVIDER_FIXES`
  from the API and all workers. The API refuses to start with capabilities
  enabled without the matching fixes.
- Remove `TF_CLIENT_REPORTS_PHONES` from the API to limit reports to web and desktop.
  Remove both reporting settings from the API to stop all reports. Counts
  already stored remain subject to the [usual retention period](README.md#optional-fault-reports).

## Returning to an earlier release

Changing `OHMAIL_IMAGE_TAG` does not undo database migrations. Do not run
older images against the upgraded database. To return to the previous
release, stop the stack with `docker compose stop` and keep its volumes.
Use the previous release's Compose files and saved `.env` on a fresh system.
[Restore the pre-upgrade dump](BACKUP.md#restoring) into an empty database
before starting the API or organizer. Changes made since the backup, such
as new drafts and Screener decisions, may be lost.
