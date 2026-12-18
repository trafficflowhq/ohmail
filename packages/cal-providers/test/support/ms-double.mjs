#!/usr/bin/env node
/**
 * A double of Microsoft Graph's calendar, for the bench. No Microsoft test account exists yet, so the
 * Microsoft adapter is tried against this: it answers as Microsoft's own pages say, call by call.
 *
 * It is a double and it is blind where the pages are: what a real mailbox does beyond them is not here.
 * Microsoft stays "built, not tried against Microsoft itself" until that trial.
 *
 *   node ms-double.mjs          listens on 127.0.0.1:8822, makes a token for this start, and writes
 *                               OHCAL_MS_DOUBLE_TOKEN and OHCAL_MS_GRAPH_BASE into .cal-bench.env (600)
 *   import { startMsDouble }    the same server inside a test process, on a port of its own
 *
 * Graph only. The sign-in (login.microsoftonline.com) is not doubled: the adapter takes a port that
 * hands it an access token, and here that token is the one made at start. Any other token gets the
 * documented 401. It never reads the accounts file and is never given a real token.
 *
 * What it answers (v1.0):
 *   GET    /me/calendars
 *   GET    /me/calendar/calendarView, /me/calendars/{id}/calendarView        ?startDateTime&endDateTime [$top $skip $select]
 *   GET    /me/calendarView/delta, /me/calendars/{id}/calendarView/delta      ?startDateTime&endDateTime | $skiptoken | $deltatoken
 *   GET    /me/events/{id}, /me/calendars/{id}/events/{id}                    a series master carries the rule
 *   GET    /me/events/{id}/instances                                         ?startDateTime&endDateTime
 *   POST   /me/events, /me/calendar/events, /me/calendars/{id}/events         201
 *   PATCH  .../events/{id}                                                   200; an occurrence becomes an exception
 *   DELETE .../events/{id}                                                   204
 *   POST   .../events/{id}/accept | tentativelyAccept | decline              202, no body
 * and, the double's own (same token): POST /__double/reset, /__double/expire-sync-state,
 * /__double/throttle {count, retryAfter}; GET /__double/state (counts).
 *
 * Read on Microsoft's pages on 2026-11-13: "event: delta", "Get incremental changes to events in a
 * calendar view", "List calendarView" (the delta round, the `@removed` shape, `Prefer: odata.maxpagesize`,
 * UTC unless `Prefer: outlook.timezone`, `$top` 1 to 1000, no `$select`/`$filter`/`$orderby`/`$search`/
 * `$expand` on delta). From before and not read again that day: the error bodies' codes, the 410 with
 * `Location` for a sync state that is gone, the 429 with `Retry-After`, the three answers' rules.
 * A query option the double does not implement gets 501 `DoubleDoesNotImplement`, never a quiet guess.
 */
import { startMsDouble as startServer } from "./ms-double-server.mjs";
import { chmodSync, existsSync, openSync, readFileSync, renameSync, unlinkSync, writeSync, closeSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ENV_FILE = join(HERE, ".cal-bench.env");
// ---------------------------------------------------------------------------------------------- start and stop

function writeEnv(pairs, drop = []) {
  const values = new Map();
  if (existsSync(ENV_FILE)) {
    for (const line of readFileSync(ENV_FILE, "utf8").split("\n")) {
      const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
      if (m) values.set(m[1], m[2]);
    }
  }
  for (const k of drop) values.delete(k);
  for (const [k, v] of Object.entries(pairs)) values.set(k, v);
  const tmp = `${ENV_FILE}.tmp-${process.pid}`;
  try {
    const fd = openSync(tmp, "w", 0o600);
    writeSync(fd, [...values].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}\n`).join(""));
    closeSync(fd);
    renameSync(tmp, ENV_FILE);
    chmodSync(ENV_FILE, 0o600);
  } catch (e) {
    if (existsSync(tmp)) unlinkSync(tmp);
    throw e;
  }
}

export function startMsDouble({ seedPath = join(HERE, "ms-seed.json"), ...options } = {}) {
  return startServer({ ...options, seed: JSON.parse(readFileSync(seedPath, "utf8")) });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const KEYS = ["OHCAL_MS_DOUBLE_TOKEN", "OHCAL_MS_GRAPH_BASE"];
  const double = await startMsDouble({ log: (line) => process.stdout.write(line + "\n") });
  writeEnv({ OHCAL_MS_DOUBLE_TOKEN: double.token, OHCAL_MS_GRAPH_BASE: double.base });
  process.stdout.write(`ms-double: listening on ${double.origin}; its token and base are in .cal-bench.env\n`);
  const stop = () => {
    writeEnv({}, KEYS);
    double.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
