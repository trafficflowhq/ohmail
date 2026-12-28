/**
 * Days by name ("2026-11-16") and where a time falls among them in the reader's zone. Every day is a
 * civil day of cal-core's arithmetic: no `Date` getter, no browser zone, no `toISOString().slice`.
 */
import {
  intlZones,
  civilFromDays,
  daysFromCivil,
  instantOf,
  isValidDate,
  wallIn,
  weekdayOf,
  type EventTime,
  type Wall,
  type ZoneSource,
} from "@ohmail/cal-core";

/** A day by name: `YYYY-MM-DD`. */
export type DayId = string;
/** A month by name: `YYYY-MM`. */
export type MonthId = string;

/** Anything placed in time: an occurrence, a record's times. `end` is exclusive. */
export interface Placed {
  readonly start: EventTime;
  readonly end: EventTime;
}

const isMomentKind = (t: EventTime) => t.kind === "instant" || t.kind === "zoned";

/**
 * With `pointMinute`, a zero-length point in time is given the whole minute it falls in, so a
 * moment holds its own minute and no longer; the wall clock alone would misplace it in a repeated
 * hour. Every other input answers as before.
 */
export function boundariesOf({ start, end }: Placed, zone: string, zones: ZoneSource, pointMinute = false) {
  const boundary = (time: EventTime) => {
    const zoned =
      time.kind === "date"
        ? { kind: "zoned" as const, tzid: zone, wall: { ...time, hour: 0, minute: 0, second: 0 } }
        : time.kind === "floating"
          ? { kind: "zoned" as const, tzid: zone, wall: time.wall }
          : time;
    return instantOf(zoned, zones)?.epochMs ?? null;
  };
  const first = boundary(start);
  const last = boundary(end);
  if (pointMinute && isMomentKind(start) && isMomentKind(end) && first !== null && first === last) {
    const minute = Math.floor(first / 60_000) * 60_000;
    return { first: minute, last: minute + 60_000 };
  }
  return first === null || last === null || first >= last ? null : { first, last };
}

const DEVICE_OFFSET = /^([+-])([01][0-9]|2[0-3]):([0-5][0-9])$/;

/**
 * The platform's rules plus the device's own bare offset, when the device reports one. Only that
 * exact spelling is answered, with the same offset at any finite moment; every other zone, moment
 * and refusal stays the platform's own answer.
 */
function withDeviceOffset(base: ZoneSource, spelling: string, offset: number): ZoneSource {
  return {
    offsetAt(tzid, epochMs, left) {
      if (tzid === spelling && Number.isFinite(epochMs)) return offset;
      return base.offsetAt(tzid, epochMs, left);
    },
  };
}

let platform: ZoneSource | null = null;
let lastSpelling: string | null | undefined;
let lastSource: ZoneSource | null = null;

/** The platform's zone rules with the device's current bare offset, read again on every call. */
export const readerZones = (): ZoneSource => {
  const rules = (platform ??= intlZones());
  let spelling: string | null = null;
  let offset = 0;
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const m = DEVICE_OFFSET.exec(zone);
    if (m !== null) {
      spelling = zone;
      offset = (Number(m[2]) * 60 + Number(m[3])) * (m[1] === "-" ? -60_000 : 60_000);
    }
  } catch {
    // No reading here: keep the platform's rules as they are.
  }
  if (spelling !== lastSpelling) {
    lastSpelling = spelling;
    lastSource = spelling === null ? null : withDeviceOffset(rules, spelling, offset);
  }
  return lastSource ?? rules;
};

const pad = (n: number, w = 2): string => String(n).padStart(w, "0");

export const dayIdOf = (n: number): DayId => {
  const c = civilFromDays(n);
  return `${pad(c.year, 4)}-${pad(c.month)}-${pad(c.day)}`;
};

/** The day number of a day by name, or null for no real date. */
export function dayNumberOf(id: string | null | undefined): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(id ?? "");
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return isValidDate(y, mo, d) ? daysFromCivil(y, mo, d) : null;
}

export const addDays = (id: DayId, n: number): DayId => dayIdOf(dayNumberOf(id)! + n);
export const monthOfDay = (id: DayId): MonthId => id.slice(0, 7);
export const firstOfMonth = (m: MonthId): DayId => `${m}-01`;
export function shiftMonth(m: MonthId, n: number): MonthId {
  const total = Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1 + n;
  return `${pad(Math.floor(total / 12), 4)}-${pad((total % 12) + 1)}`;
}
/** Monday 0 to Sunday 6. */
export const weekdayOfDay = (id: DayId): number => weekdayOf(dayNumberOf(id)!);
/** The first day of the week a day is in, the week starting on `weekStart` (Monday 0). */
export function weekStartOf(id: DayId, weekStart: number): DayId {
  const n = dayNumberOf(id)!;
  return dayIdOf(n - ((weekdayOf(n) - weekStart + 7) % 7));
}

/** Where a placed thing falls among days for one reader. */
export interface DaySpan {
  /** Its first and last day, both shown. */
  readonly first: DayId;
  readonly last: DayId;
  /** A date, not a moment: it stands over whole days. */
  readonly allDay: boolean;
  /** Minutes after midnight on its first day, on the reader's clock; null for a whole day. */
  readonly startMinute: number | null;
  /**
   * The end's minutes after midnight on the reader's clock; null for a whole day. An end on a day
   * past the last day belongs to that last day as its whole end: 1440, the day counted whole. A clock
   * that skips midnight (a zone's shift into a later offset) shows the end on the next morning,
   * already past 00:00, and is still that day's whole end.
   */
  readonly endMinute: number | null;
}

const minutesOf = (w: Wall): number => w.hour * 60 + w.minute;
const dayOfWall = (w: Wall): number => daysFromCivil(w.year, w.month, w.day);

/** The reader's clock at a time: a moment through the zone, a zoneless time as written. */
function clockOf(
  t: Exclude<EventTime, { kind: "date" }>,
  zone: string,
  zones: ZoneSource,
  back = 0,
): Wall | null {
  if (t.kind === "floating") {
    if (!back) return t.wall;
    const n = dayOfWall(t.wall) * 86_400 + t.wall.hour * 3600 + t.wall.minute * 60 + t.wall.second - 1;
    const c = civilFromDays(Math.floor(n / 86_400));
    const s = n - Math.floor(n / 86_400) * 86_400;
    return { ...c, hour: Math.floor(s / 3600), minute: Math.floor((s % 3600) / 60), second: s % 60 };
  }
  const at = instantOf(t, zones);
  return at === null ? null : wallIn(at.epochMs - back, zone, zones);
}

/** The same span as daySpanOf, but first and last as day numbers: no day names printed. */
export function numberedSpanOf(p: Placed, zone: string, zones: ZoneSource) {
  const { start, end } = p;
  if (start.kind === "date") {
    const a = daysFromCivil(start.year, start.month, start.day);
    const z = end.kind === "date" ? daysFromCivil(end.year, end.month, end.day) - 1 : a;
    return {
      first: a,
      last: Math.max(a, z),
      allDay: true,
      startMinute: null,
      endMinute: null,
    };
  }
  const s = clockOf(start, zone, zones);
  if (s === null) return null;
  const a = dayOfWall(s);
  let z = a;
  let endMinute: number | null = minutesOf(s);
  if (end !== start && end.kind !== "date") {
    /* The last instant it holds is a moment before its end; one with no length holds its start alone. */
    const resolved = end.kind === "zoned" ? instantOf(end, zones) : end;
    if (resolved === null) return null;
    const e = clockOf(resolved, zone, zones, 1);
    const shown = clockOf(resolved, zone, zones);
    if (e === null || shown === null) return null;
    z = Math.max(a, dayOfWall(e));
    /* An end shown on a day past the last day belongs to that last day as its whole end, whether the
       next day began at midnight or the clock skipped the midnight and began later. */
    endMinute = dayOfWall(shown) > z ? 1440 : minutesOf(shown);
  }
  return { first: a, last: z, allDay: false, startMinute: minutesOf(s), endMinute };
}

/**
 * The days a thing stands on for a reader in `zone`. A date's end is exclusive, so a one-day event
 * ends on its own day; a timed end at midnight belongs to the day before. Null where a zone is not
 * known here: such a time is not guessed onto a day.
 */
export function daySpanOf(p: Placed, zone: string, zones: ZoneSource = readerZones()): DaySpan | null {
  const span = numberedSpanOf(p, zone, zones);
  return span === null ? null : { ...span, first: dayIdOf(span.first), last: dayIdOf(span.last) };
}
