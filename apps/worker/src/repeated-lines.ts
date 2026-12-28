import type { LogFields, Logger } from "@trafficflow/core";

/** A visit or a pass this long is written however often it comes: it is what someone looks for in the log. */
const SLOW_MS = 30_000;

const over = (value: unknown): boolean => typeof value === "number" && value >= SLOW_MS;

/** The lines a mailbox writes on every visit, new mail or not, and what makes one of them news. */
const EVERY_VISIT: Readonly<Record<string, (fields: LogFields) => boolean>> = {
  mailbox_visit: (f) => f.woken === true || over(f.visitMs),
  imap_sync_turn: (f) =>
    (typeof f.distinctCreates === "number" && f.distinctCreates > 0) ||
    [f.selectMs, f.metadataMs, f.mimeMs, f.commitMs].some(over),
  cycle_phases: (f) => over(f.rotationMs) || over(f.tailMs),
  backfill_progress: () => false,
  lease_permit_granted: () => false,
};

/**
 * AN OWN SERVER AT REST WRITES LITTLE. One line of each routine kind per mailbox stands for `everyMs`, with the
 * number of lines it stands for in `count`; a line with news is written as it is. Zero, the default, hands the
 * logger back untouched, so a host whose log is read by its operator's tools keeps every line.
 */
export function sumRepeatedLines(log: Logger, everyMs: number, now: () => number = Date.now): Logger {
  if (everyMs <= 0) return log;
  const last = new Map<string, { at: number; held: number }>();
  const wrap = (inner: Logger, bound: LogFields): Logger => ({
    level: inner.level,
    child: (fields) => wrap(inner.child(fields), { ...bound, ...fields }),
    debug: (event, fields) => inner.debug(event, fields),
    info: (event, fields) => {
      const said = { ...bound, ...fields };
      if (!Object.hasOwn(EVERY_VISIT, event) || EVERY_VISIT[event]!(said)) return inner.info(event, fields);
      const key = `${event} ${String(said.mailboxId ?? "")}`;
      const before = last.get(key);
      if (before && now() - before.at < everyMs) {
        before.held += 1;
        return;
      }
      last.set(key, { at: now(), held: 0 });
      inner.info(event, before?.held ? { ...fields, count: before.held + 1 } : fields);
    },
    warn: (event, fields) => inner.warn(event, fields),
    error: (event, fields) => inner.error(event, fields),
  });
  return wrap(log, {});
}
