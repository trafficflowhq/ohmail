/**
 * The key of one occurrence of a series: what a changed occurrence names with its RECURRENCE-ID,
 * what a provider that hands over expanded days names as the original start, and what a store keeps
 * an occurrence under. One form for all of them, so that the same occurrence met twice is one.
 */
import { civilFromDays, dayNumber, MS_PER_DAY, MS_PER_SECOND, resolveWall, wallIn } from "../time/arith.js";
import type { EventTime, PlainDate, Wall, ZoneSource } from "../time/types.js";

const SECONDS_PER_DAY = 86_400;

/**
 * Which occurrence of a series: the moment it was first at, where that can be said; else the clock
 * time as written with its zone's name (empty for none); a day for a series of whole days.
 */
export type RecurrenceKey =
  | { readonly kind: "instant"; readonly epochMs: number }
  | { readonly kind: "wall"; readonly wall: Wall; readonly tzid: string }
  | { readonly kind: "date"; readonly date: PlainDate };

export function recurrenceKeyOf(t: EventTime, zones: ZoneSource): RecurrenceKey {
  switch (t.kind) {
    case "date":
      return { kind: "date", date: t };
    case "instant":
      return { kind: "instant", epochMs: t.epochMs };
    case "floating":
      return { kind: "wall", wall: t.wall, tzid: "" };
    case "zoned": {
      const epochMs = resolveWall(t.wall, t.tzid, zones);
      return epochMs === null ? { kind: "wall", wall: t.wall, tzid: t.tzid } : { kind: "instant", epochMs };
    }
  }
}

const pad = (n: number, width = 2): string => String(n).padStart(width, "0");

/**
 * The key as a string to compare and to store. The same form the invitation card's reader gives a
 * RECURRENCE-ID: the milliseconds of the moment, or of a day's UTC midnight; else zone, clock time
 * to the minute (seconds only when there are any) and `false` for "not a whole day".
 */
export function recurrenceKeyString(key: RecurrenceKey): string {
  if (key.kind === "instant") return String(key.epochMs);
  if (key.kind === "date") return String(dayNumber(key.date) * SECONDS_PER_DAY * MS_PER_SECOND);
  const w = key.wall;
  return `${key.tzid}|${pad(w.year, 4)}${pad(w.month)}${pad(w.day)}T${pad(w.hour)}${pad(w.minute)}${w.second === 0 ? "" : pad(w.second)}|false`;
}

const DIGITS = /^-?\d+$/;
// The zone is greedy: a name may carry a bar or a line break, so it runs up to the anchored clock suffix.
const WALL_KEY = /^(.*)\|(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?\|false$/s;

/**
 * The time a stored key string names, in the kind the series starts in: the core writes a moment's milliseconds
 * (a day's UTC midnight for a series of whole days), or `zone|clock|false` where no moment could be said.
 */
export function keyTimeOf(key: string, seriesStart: EventTime | null): EventTime | null {
  if (DIGITS.test(key)) {
    const ms = Number(key);
    if (seriesStart?.kind === "date") {
      if (ms % MS_PER_DAY !== 0) return null;
      return { kind: "date", ...civilFromDays(ms / MS_PER_DAY) };
    }
    return { kind: "instant", epochMs: ms };
  }
  const m = WALL_KEY.exec(key);
  if (!m) return null;
  const wall = {
    year: Number(m[2]),
    month: Number(m[3]),
    day: Number(m[4]),
    hour: Number(m[5]),
    minute: Number(m[6]),
    second: m[7] === undefined ? 0 : Number(m[7]),
  };
  return m[1] === "" ? { kind: "floating", wall } : { kind: "zoned", wall, tzid: m[1]! };
}

/**
 * Does `named`, the key a letter's occurrence got, name the occurrence kept under `kept`? A letter names a day in a zone
 * of its file's own by the clock time and the zone's bare name; a calendar has read the file, and keeps the moment and
 * (`zone`) a zone with the same clock.
 */
export function namesOccurrence(
  named: string,
  kept: string,
  zone: string | null | undefined,
  zones: ZoneSource,
): boolean {
  if (named === kept) return true;
  // Only a wall key can name a different stored moment: two digits, or two wall keys, never do.
  if (!zone || !named.endsWith("|false")) return false;
  const day = keyTimeOf(named, null);
  const moment = keyTimeOf(kept, null);
  if (day?.kind !== "zoned" || moment?.kind !== "instant") return false;
  if (zones.offsetAt(day.tzid, 0) !== null) return false;
  const wall = wallIn(moment.epochMs, zone, zones);
  return wall !== null && recurrenceKeyString({ kind: "wall", wall, tzid: day.tzid }) === named;
}
