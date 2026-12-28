/**
 * THE ONE PLACE A ROW'S RANGE IS WORKED OUT.
 *
 * `cal_events` keeps every time as written; `starts_at`, `ends_at` and `occurrence_at` exist only
 * so that "which events can touch these days" is a question an index answers. They are derived
 * here and nowhere else, by every writer, so the first load, the device's span and the sweep all
 * read the same range. Exact for an instant and a known zone; a day, a floating clock time or an
 * unknown zone is read as UTC, and every reader widens its span by {@link CALENDAR_RANGE_SLACK_MS}.
 */
import { parseDateTime, parseDuration } from "../ical/values.js";
import { MAX_OCCURRENCES_PER_EXPANSION, MAX_STEPS_PER_EXPANSION } from "../limits.js";
import { walkRule } from "../recur/expand.js";
import { keyTimeOf } from "../recur/key.js";
import { parseRRule, type Until } from "../recur/rrule.js";
import { atClock, clockOf, UNKNOWN_ZONE_BEHIND_MS } from "../recur/span.js";
import { resolveWall, wallIn, wallSeconds } from "../time/arith.js";
import { exactSeconds, nominalDays, shiftWall } from "../time/duration.js";
import type { EventTime, Wall, ZoneSource } from "../time/types.js";
import { intlZones } from "../time/zones.js";
import { DAY_MS, eventTimeOf, momentOrUtc, type StoredTime } from "./time.js";

/** How far a time read as UTC can be from the moment it meant: the earliest clock on Earth. */
export const CALENDAR_RANGE_SLACK_MS = UNKNOWN_ZONE_BEHIND_MS;

/** What a row's range is derived from: its times as written, its rules and its added dates. */
export interface EventRangeInput {
  readonly start: StoredTime;
  readonly end: StoredTime | null;
  /** iCalendar's form (`PT1H`), never beside an end. */
  readonly duration: string | null;
  /** RRULE values. */
  readonly rules: readonly string[];
  readonly added: readonly StoredTime[];
  /** The calendar core's key of the occurrence this row replaces; `""` for none. */
  readonly recurrenceId: string;
}

export interface EventRange {
  readonly startsAt: Date;
  /** `null` only for a series that does not end. */
  readonly endsAt: Date | null;
  readonly occurrenceAt: Date | null;
}

/**
 * The row's range, or `null` when its start cannot be read: such a row is in no window on any
 * device, so a writer refuses it rather than store it.
 */
export function derivedRange(input: EventRangeInput, zones: ZoneSource = intlZones()): EventRange | null {
  const start = eventTimeOf(input.start);
  if (start === null) return null;
  const startMs = momentOrUtc(start, zones);
  const { length, endOf } = lengthOf(start, startMs, input, zones);
  let firstMs = startMs;
  let lastEndMs: number | null = endOf(start, startMs);
  for (const a of input.added) {
    const t = eventTimeOf(a);
    if (t === null) continue;
    const at = momentOrUtc(t, zones);
    firstMs = Math.min(firstMs, at);
    lastEndMs = Math.max(lastEndMs, endOf(t, at));
  }
  if (input.rules.length > 0) {
    const lastEnd = lastEndOf(input, start, startMs, length, endOf, zones);
    lastEndMs = lastEnd === null ? null : Math.max(lastEndMs, lastEnd);
  }
  const occurrenceAt = input.recurrenceId === "" ? null : occurrenceMoment(input.recurrenceId, zones);
  // A row that replaces an occurrence nobody can place hides nothing anywhere: refused like a start.
  if (input.recurrenceId !== "" && occurrenceAt === null) return null;
  return {
    startsAt: new Date(firstMs),
    endsAt: lastEndMs === null ? null : new Date(lastEndMs),
    occurrenceAt,
  };
}

/** How long one occurrence lasts, and its end wherever it starts: a day for a day with neither. */
function lengthOf(
  start: EventTime,
  startMs: number,
  input: EventRangeInput,
  zones: ZoneSource,
): { length: number; endOf: (t: EventTime, at: number) => number } {
  if (input.end !== null) {
    const end = eventTimeOf(input.end);
    if (end !== null) {
      const fixed = Math.max(0, momentOrUtc(end, zones) - startMs);
      return { length: fixed, endOf: (_, at) => at + fixed };
    }
  }
  if (input.duration !== null) {
    const d = parseDuration(input.duration);
    if (d !== null) {
      const days = nominalDays(d);
      const seconds = exactSeconds(d) * 1000;
      const length = Math.max(0, days * DAY_MS + seconds);
      // Whole days on a zoned time: keep the wall clock, so a day-long appointment ends at the
      // same local time the day after, even across a clock change. Exact seconds come after.
      if (days > 0) {
        return {
          length,
          endOf: (t, at) => {
            if (t.kind === "zoned") {
              const moved = shiftWall(t.wall, days, 0);
              const movedMs =
                moved.year >= 1 && moved.year <= 9999 ? resolveWall(moved, t.tzid, zones) : null;
              if (movedMs !== null) return Math.max(at, movedMs + seconds);
            }
            return at + length;
          },
        };
      }
      return { length, endOf: (_, at) => at + length };
    }
  }
  const length = start.kind === "date" ? DAY_MS : 0;
  return { length, endOf: (_, at) => at + length };
}

/**
 * The latest end any rule can reach, or `null` when one never ends: no COUNT and no UNTIL, a
 * rule the core cannot read, or one whose walk stopped at a ceiling before its end. An endless
 * answer is the safe one — the series is then held in every span after its start. A floating
 * UNTIL on a zoned series is read on that zone's own clock, not on UTC's.
 */
function lastEndOf(
  input: EventRangeInput,
  start: EventTime,
  startMs: number,
  length: number,
  endOf: (t: EventTime, at: number) => number,
  zones: ZoneSource,
): number | null {
  let last = endOf(start, startMs);
  for (const text of input.rules) {
    const rule = parseRRule(text);
    if (rule === null || (rule.count === null && rule.until === null)) return null;
    if (rule.until !== null) {
      if (rule.until.kind === "floating" && start.kind === "zoned") {
        const cutoff = atClock(start, rule.until.wall);
        const at = momentOrUtc(cutoff, zones);
        last = Math.max(last, endOf(cutoff, at));
      } else {
        // An UNTIL in UTC is read on the start's own clock too, so a day-long last occurrence keeps its local end.
        const at = untilMoment(rule.until, start, zones);
        const wall = start.kind === "zoned" ? wallIn(at, start.tzid, zones) : null;
        last = Math.max(last, at + length, wall === null ? 0 : endOf(atClock(start, wall), at));
      }
      continue;
    }
    const walk = walkRule(rule, clockOf(start), {
      dateOnly: start.kind === "date",
      maxSteps: MAX_STEPS_PER_EXPANSION,
      maxPerPeriod: MAX_OCCURRENCES_PER_EXPANSION,
    });
    for (let w = walk.next(); w !== null; w = walk.next()) {
      const at = atClock(start, w);
      last = Math.max(last, endOf(at, momentOrUtc(at, zones)));
    }
    if (walk.capped) return null;
  }
  return last;
}

/** The latest moment an UNTIL lets a start be at: for a date, the later of UTC's next midnight and the start zone's. */
function untilMoment(until: Until, start: EventTime, zones: ZoneSource): number {
  if (until.kind !== "date") return momentOrUtc(until, zones);
  let bound = momentOrUtc(until, zones) + DAY_MS;
  if (start.kind === "zoned") {
    const nextLocalMidnight = momentOrUtc(atClock(start, shiftWall(clockOf(until), 1, 0)), zones);
    if (nextLocalMidnight > bound) bound = nextLocalMidnight;
  }
  return bound;
}

/**
 * The moment of the occurrence a key names (the core's `recurrenceKeyString`): milliseconds for an
 * instant or a day, else `zone|clock|false`, read in that zone where it is known and as UTC where not.
 */
function occurrenceMoment(key: string, zones: ZoneSource): Date | null {
  if (/^-?\d{1,16}$/.test(key)) return new Date(Number(key));
  // A zone name may carry a bar, so the key's own anchored reader splits zone from clock.
  const keyed = keyTimeOf(key, null);
  if (keyed !== null && keyed.kind === "zoned") {
    const fromKey = parseClockText(key.slice(keyed.tzid.length + 1, -6));
    if (fromKey !== null) return momentInZone(fromKey.wall, keyed.tzid, zones);
  }
  // Fall back to the plain split so older accepted forms still work.
  const [tzid, clock] = key.split("|");
  const parsed = clock === undefined ? null : parseClockText(clock);
  if (parsed === null || tzid === undefined) return null;
  return momentInZone(parsed.wall, tzid, zones);
}

function parseClockText(clock: string): { wall: Wall; utc: boolean } | null {
  return parseDateTime(clock.length === 13 ? `${clock}00` : clock);
}

function momentInZone(wall: Wall, tzid: string, zones: ZoneSource): Date {
  const ms = tzid === "" ? null : resolveWall(wall, tzid, zones);
  return new Date(ms ?? wallSeconds(wall) * 1000);
}
