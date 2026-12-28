/**
 * A file's own zone, told by a name the platform has. A calendar may name a zone no platform knows
 * ("Customized Time Zone") and define it in the same text. The definition says the clock exactly,
 * but it stays with the file: a row, a record and a device keep a zone's name only. So the times of
 * such a file are told in a zone of the platform's list whose clock is the defined one over the
 * event's days, and every device then reads them by itself.
 *
 * The component a time came from is not touched: what is written back is the file as it was.
 */
import { civilFromDays, daysFromCivil, MS_PER_DAY, MS_PER_SECOND, resolveWall } from "../time/arith.js";
import type { EventTime, ZonedTime, ZoneSource } from "../time/types.js";
import { WINDOWS_ZONES } from "../time/windows-zones.js";
import { fileZones, type ZoneDefinition } from "../time/zones.js";
import type { CalEvent } from "./event.js";

/**
 * One zone for each clock there is, those whose clocks change first: a definition good for one
 * event's days alone says nothing of the rest of the year, and most such zones do change.
 */
const CLOCKS: readonly string[] = [
  "Europe/Berlin",
  "Europe/London",
  "Europe/Athens",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Halifax",
  "America/St_Johns",
  "America/Anchorage",
  "America/Adak",
  "America/Havana",
  "America/Santiago",
  "America/Miquelon",
  "America/Nuuk",
  "Atlantic/Azores",
  "Europe/Chisinau",
  "Africa/Cairo",
  "Asia/Jerusalem",
  "Asia/Beirut",
  "Australia/Sydney",
  "Australia/Adelaide",
  "Australia/Lord_Howe",
  "Pacific/Auckland",
  "Pacific/Chatham",
  "Pacific/Norfolk",
  "Pacific/Easter",
  "Etc/UTC",
  "Africa/Lagos",
  "Africa/Johannesburg",
  "Europe/Istanbul",
  "Asia/Tehran",
  "Asia/Dubai",
  "Asia/Kabul",
  "Asia/Karachi",
  "Asia/Kolkata",
  "Asia/Kathmandu",
  "Asia/Dhaka",
  "Asia/Yangon",
  "Asia/Bangkok",
  "Asia/Shanghai",
  "Australia/Eucla",
  "Asia/Tokyo",
  "Australia/Darwin",
  "Australia/Brisbane",
  "Pacific/Guadalcanal",
  "Pacific/Fiji",
  "Pacific/Tongatapu",
  "Pacific/Kiritimati",
  "Atlantic/Cape_Verde",
  "America/Noronha",
  "America/Sao_Paulo",
  "America/Puerto_Rico",
  "America/Bogota",
  "America/Mexico_City",
  "America/Phoenix",
  "Pacific/Pitcairn",
  "Pacific/Gambier",
  "Pacific/Marquesas",
  "Pacific/Honolulu",
  "Pacific/Pago_Pago",
  "Etc/GMT+12",
  "Africa/Casablanca",
  "Asia/Almaty",
];

/** Two clocks are compared over whole years from the first day on: every change that comes back each year lies in them. */
const COMPARED_YEARS = 2;
/** And over no more than this, however far apart a file's days lie. */
const COMPARED_YEARS_MAX = 10;
const STEP_MS = 7 * MS_PER_DAY;
const YEAR_MS = 366 * MS_PER_DAY;

/** The moments at which two clocks that differ would show it: a week apart, and either side of every change of the defined one. */
function momentsOf(
  tzid: string,
  defined: ZoneSource,
  fromMs: number,
  toMs: number,
): readonly number[] | null {
  const out: number[] = [];
  let offset: number | null = null;
  for (let at = fromMs; ; at = Math.min(at + STEP_MS, toMs)) {
    const here = defined.offsetAt(tzid, at);
    if (here === null) return null;
    if (offset !== null && here !== offset) {
      let [lo, hi] = [out.at(-1)!, at];
      while (hi - lo > MS_PER_SECOND) {
        const mid = lo + Math.floor((hi - lo) / 2 / MS_PER_SECOND) * MS_PER_SECOND;
        if (defined.offsetAt(tzid, mid) === offset) lo = mid;
        else hi = mid;
      }
      out.push(lo, hi);
    }
    offset = here;
    out.push(at);
    if (at >= toMs) return out;
  }
}

/** The first list, widened with the Exchange mappings, so a city missing from it needs no entry of its own. */
const ALL_CLOCKS: readonly string[] = Array.from(new Set([...CLOCKS, ...Object.values(WINDOWS_ZONES)]));

function clockLike(
  tzid: string,
  defined: ZoneSource,
  platform: ZoneSource,
  fromMs: number,
  toMs: number,
): string | null {
  const moments = momentsOf(tzid, defined, fromMs, toMs);
  if (moments === null) return null;
  const offsets = moments.map((at) => defined.offsetAt(tzid, at));
  const changes = offsets.some((at) => at !== offsets[0]);
  return (
    (changes ? ALL_CLOCKS : CLOCKS).find((name) =>
      moments.every((at, i) => platform.offsetAt(name, at) === offsets[i]),
    ) ?? null
  );
}

/** What a definition was found to be, by the years it was asked over: a feed names one zone in every event. */
const FOUND = new WeakMap<ZoneDefinition, Map<string, string | null>>();

function clockOverYears(
  zone: ZoneDefinition,
  defined: ZoneSource,
  platform: ZoneSource,
  fromMs: number,
  toMs: number,
): string | null {
  const first = civilFromDays(Math.floor(fromMs / MS_PER_DAY)).year;
  const last = Math.min(
    Math.max(civilFromDays(Math.floor(toMs / MS_PER_DAY)).year + 1, first + COMPARED_YEARS),
    first + COMPARED_YEARS_MAX,
  );
  const key = `${first}-${last}`;
  const found = FOUND.get(zone) ?? new Map<string, string | null>();
  FOUND.set(zone, found);
  let name = found.get(key);
  if (name === undefined) {
    name = clockLike(
      zone.tzid,
      defined,
      platform,
      daysFromCivil(first, 1, 1) * MS_PER_DAY,
      daysFromCivil(last, 1, 1) * MS_PER_DAY,
    );
    found.set(key, name);
  }
  return name;
}

/**
 * A definition that keeps one offset at every onset, on the clock before and after each: then the
 * zone is a fixed offset, which the Etc names tell at the opposite sign, whole hours only.
 */
function fixedName(zone: ZoneDefinition, platform: ZoneSource): string | null {
  const [first] = zone.observances;
  if (first === undefined) return null;
  const fixed = first.offsetFrom;
  if (!zone.observances.every((o) => o.offsetFrom === fixed && o.offsetTo === fixed)) return null;
  const hours = fixed / 3600;
  if (!Number.isInteger(hours) || hours < -12 || hours > 14) return null;
  const name = hours === 0 ? "Etc/UTC" : `Etc/GMT${hours < 0 ? `+${-hours}` : `-${hours}`}`;
  return platform.offsetAt(name, 0) === fixed * 1000 ? name : null;
}

const timesOf = (e: CalEvent): (EventTime | null)[] => [
  e.start,
  e.end,
  e.recurrenceId,
  ...e.excluded,
  ...e.added.flatMap((a) => [a.start, a.end]),
];

/**
 * The events with every time in a zone only `definitions` know told in one the platform knows. Where
 * no zone of the platform's keeps the defined clock, a single event's times become the moments they
 * are, and a series is left as written. Events that name no such zone come back as they are.
 */
export function inKnownZones(
  events: readonly CalEvent[],
  definitions: readonly ZoneDefinition[],
  platform: ZoneSource,
): readonly CalEvent[] {
  const own = new Map<string, { from: number; to: number }>();
  const defined = fileZones(definitions);
  for (const t of events.flatMap(timesOf)) {
    if (t?.kind !== "zoned") continue;
    const asked = own.has(t.tzid) || platform.offsetAt(t.tzid, 0) === null;
    const at = asked ? resolveWall(t.wall, t.tzid, defined) : null;
    if (at === null) continue;
    const span = own.get(t.tzid);
    if (span === undefined) own.set(t.tzid, { from: at, to: at });
    else {
      span.from = Math.min(span.from, at);
      span.to = Math.max(span.to, at);
    }
  }
  if (own.size === 0) return events;
  const series = new Set<string | CalEvent>();
  for (const e of events) {
    if (e.recurrenceId !== null || e.rules.length > 0 || e.added.length > 0) series.add(e.uid ?? e);
  }
  const names = new Map<string, string | null>();
  for (const [tzid, { from, to }] of own) {
    const zone = definitions.find((d) => d.tzid === tzid)!;
    // A definition written for one event says nothing true of the time before it: then its own days alone are compared.
    const until = Math.min(
      series.size > 0 ? Math.max(to, from + COMPARED_YEARS * YEAR_MS) : to,
      from + COMPARED_YEARS_MAX * YEAR_MS,
    );
    names.set(
      tzid,
      clockOverYears(zone, defined, platform, from, to) ??
        clockLike(tzid, defined, platform, from, until) ??
        fixedName(zone, platform),
    );
  }
  const told = (t: ZonedTime, inSeries: boolean): EventTime => {
    const name = names.get(t.tzid);
    if (name === undefined) return t;
    if (name !== null) return { ...t, tzid: name };
    // A one-off event's times are answered by the file's own definition, even when another event in the file repeats.
    const at = inSeries ? null : resolveWall(t.wall, t.tzid, defined);
    return at === null ? t : { kind: "instant", epochMs: at };
  };
  return events.map((e) => {
    const inSeries = series.has(e.uid ?? e);
    const time = <T extends EventTime | null>(t: T): T | EventTime =>
      t?.kind === "zoned" ? told(t, inSeries) : t;
    return {
      ...e,
      start: time(e.start),
      end: time(e.end),
      recurrenceId: time(e.recurrenceId),
      excluded: e.excluded.map(time),
      added: e.added.map((a) => ({ ...a, start: time(a.start), end: time(a.end) })),
    };
  });
}
