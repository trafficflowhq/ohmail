/**
 * A subscription by address, read: one calendar file at an address a person typed. The address is
 * a secret (whoever has it reads the calendar), so it is asked for where the request is made and
 * stands in no answer, no token and no id.
 *
 * The file is a stranger's text. It leaves through the request port that was handed in, which
 * decides what may be fetched; it is read by the calendar core alone, under the core's ceilings;
 * and it is taken whole or not at all. A reading replaces the calendar's set: `mode` is always
 * `whole`, in one page.
 */
import {
  DEFAULT_LIMITS, MAX_CALENDAR_TEXT_CHARS, calendarInfo, componentsOf, exactSeconds, nominalDays, propertyOf, inKnownZones, readCalendars, zoneDefinitionsOf, writeComponent,
  type CalEvent, type CalObject, type Component, type DroppedComponent, type Duration, type EventTime, type Limits, type Property, type ReadRefusal,
} from "@ohmail/cal-core";
import { subscriptionAddresses } from "../address.js";
import { MAX_CALENDAR_NAME_CHARS, MAX_COLOR_CHARS, MAX_FEED_ZONE_DEFINITIONS } from "../limits.js";
import type { Answer, CalendarReader, ChangeItem, ChangePage, Connection, LeftReason } from "../port.js";
import type { ProviderRefusal } from "../refusals.js";
import { retryAfterMs, textOf, type AdapterDeps, type HttpAnswer } from "../request/index.js";
import { addressKey, hashOf, heldInterval, keptValidator, stateOf, tokenOf, type FeedState } from "./validators.js";

export interface IcsLimits {
  /** The calendar reader's own ceilings. */
  readonly read: Limits;
  /**
   * Characters of zone definitions carried into the events' own objects, over one file. A
   * definition is written once in a file and named by any number of its events, so carrying it
   * with each of them multiplies it: this is what that may come to.
   */
  readonly maxZoneTextChars: number;
}

type Refused = Extract<Answer<never>, { ok: false }>;
const refuse = (reason: ProviderRefusal, retryAfterMs: number | null = null): Refused => ({ ok: false, reason, retryAfterMs });

/** The one calendar a subscription has. Its id says nothing: the address is the connection's. */
const CALENDAR_ID = "subscription";
/** What an event's own object says made it: this program, from a file's event. */
const PRODID = "-//ohmail//Calendar subscription//EN";
const ACCEPT = "text/calendar, text/plain;q=0.5, */*;q=0.1";
const MS_PER_SECOND = 1000;
const SECONDS_PER_DAY = 86_400;

/** The calendar reader's refusals that say "more than is read"; its others say "not readable". */
const TOO_MUCH: ReadonlySet<ReadRefusal> = new Set(["too_large", "too_many_lines", "too_many_parts", "line_too_long", "too_many_parameters", "too_many_components", "too_deep"]);

/** A status that is no file, as a word. */
function refusalOf(status: number): ProviderRefusal {
  // The address is private, or the key in it was withdrawn: there is no password to ask for.
  if (status === 401 || status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 410) return "ended";
  if (status === 429 || status === 503) return "throttled";
  if (status >= 500) return "unavailable";
  if (status >= 300 && status < 400) return "redirect_invalid";
  if (status >= 200 && status < 300) return "not_a_calendar";
  return "unknown";
}

/** The file's wish for the time between two asks, held inside the floor and the ceiling; `null` when it states none that is a length of time. */
function refreshOf(wish: Duration | null): number | null {
  if (wish === null) return null;
  const ms = (nominalDays(wish) * SECONDS_PER_DAY + exactSeconds(wish)) * MS_PER_SECOND;
  return Number.isFinite(ms) && ms > 0 ? heldInterval(ms) : null;
}

/** The first calendar in file order that states a usable interval; `null` when none does. */
function refreshAcross(calendars: readonly CalObject[]): number | null {
  for (const calendar of calendars) {
    const ms = refreshOf(calendarInfo(calendar).refreshInterval);
    if (ms !== null) return ms;
  }
  return null;
}

const shown = (text: string | null, max: number): string | null => (text !== null && text.length <= max ? text : null);
const line = (name: string, value: string): Property => ({ name, params: [], value });

// A server may fold inside a character, between the bytes of one UTF-8 sequence: a fold sits
// between a lead or continuation byte and a continuation byte, at a line break (CR LF, CR or LF)
// plus a fold marker, as unfold takes any such line break. Only those fold bytes are taken out,
// then the whole body is read again strictly; any failure keeps the plain text.
const isLeadOrContinuation = (byte: number): boolean =>
  (byte >= 0x80 && byte <= 0xbf) || (byte >= 0xc2 && byte <= 0xf4);
const isContinuation = (byte: number): boolean => byte >= 0x80 && byte <= 0xbf;
const isFoldMarker = (byte: number): boolean => byte === 0x20 || byte === 0x09;

/** How many bytes the fold at `at` takes: the line break plus one fold marker, else none. */
const foldBetweenBytes = (body: Uint8Array, at: number): number => {
  if (at <= 0 || !isLeadOrContinuation(body[at - 1]!)) return 0;
  if (body[at] !== 0x0d && body[at] !== 0x0a) return 0;
  const marker = body[at] === 0x0d && body[at + 1] === 0x0a ? at + 2 : at + 1;
  if (marker + 1 >= body.length || !isFoldMarker(body[marker]!) || !isContinuation(body[marker + 1]!)) return 0;
  return marker + 1 - at;
};

/** The head of a calendar file the byte pairs are read against when no mark says the byte order. */
const BEGIN = "BEGIN:VCALENDAR";

/**
 * The encoding of a feed: a byte order mark still decides first. An unmarked body of even length
 * may be utf-16 anyway: its first pairs must read the calendar's head, with every partner byte
 * zero and the letters compared without case, so a plain UTF-8 file never matches.
 */
const feedEncoding = (body: Uint8Array): "utf-16le" | "utf-16be" | null => {
  if (body[0] === 0xff && body[1] === 0xfe) return "utf-16le";
  if (body[0] === 0xfe && body[1] === 0xff) return "utf-16be";
  if (body.length < 2 * BEGIN.length || body.length % 2 !== 0) return null;
  // Step over blank CR or LF pairs until the head: a pair only counts when it is a whole CR or LF,
  // in the pair's own byte order, so a plain UTF-8 file never matches.
  const isBlankPair = (lower: boolean, at: number): boolean => {
    const own = lower ? at : at + 1;
    const partner = lower ? at + 1 : at;
    const value = body[own];
    return (value === 0x0d || value === 0x0a) && body[partner] === 0;
  };
  // Step once per byte order: a feed is one order or the other, never both at once.
  let offset = 0;
  for (const lower of [true, false]) {
    let seen = 0;
    while (seen + 2 <= body.length && isBlankPair(lower, seen)) seen += 2;
    if (seen > offset) offset = seen;
  }
  // A B beside the zero of a pair names the byte order: first byte holds it for utf-16le, second for utf-16be.
  const at = body[offset];
  const first: "utf-16le" | "utf-16be" | null =
    at === 0x42 || at === 0x62 ? "utf-16le" : body[offset + 1] === 0x42 || body[offset + 1] === 0x62 ? "utf-16be" : null;
  if (first === null) return null;
  const lower = first === "utf-16le";
  const head = body.subarray(offset);
  for (let i = 0; i < BEGIN.length; i++) {
    const own = lower ? i * 2 : i * 2 + 1;
    const partner = lower ? i * 2 + 1 : i * 2;
    if (head[partner] !== 0) return null;
    if (String.fromCharCode(head[own]!).toLowerCase() !== BEGIN[i]!.toLowerCase()) return null;
  }
  // The head must be followed by a line break, CR or LF.
  const after = lower ? 2 * BEGIN.length : 2 * BEGIN.length + 1;
  if (head[after] !== 0x0d && head[after] !== 0x0a) return null;
  return first;
};

/** The two western labels a feed may declare for itself; only these two are ever honoured. */
const LEGACY_CHARSET = /;\s*charset\s*=\s*(?:"(?:windows-1252|iso-8859-1)"|windows-1252|iso-8859-1)\s*(?=;|$)/i;

function readBody(body: Uint8Array, contentType: string | null): string {
  const marked = feedEncoding(body);
  if (marked !== null) {
    // The decoder strips the mark itself; a throw falls through to the plain byte path.
    try {
      return new TextDecoder(marked, { fatal: true }).decode(body);
    } catch {
      // Fall through.
    }
  }
  const plain = textOf(body);
  if (!plain.includes("\uFFFD")) return plain;
  const written = new Uint8Array(body.length);
  let write = 0;
  let found = false;
  for (let i = 0; i < body.length; i++) {
    const taken = foldBetweenBytes(body, i);
    if (taken > 0) {
      found = true;
      i += taken - 1;
      continue;
    }
    written[write++] = body[i]!;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(found ? written.subarray(0, write) : body);
  } catch {
    // The file names a legacy western encoding itself: read its bytes as that, never a guess.
    if (marked !== null || (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf)) return plain;
    if (LEGACY_CHARSET.exec(contentType ?? "") === null) return plain;
    try {
      return new TextDecoder("windows-1252").decode(body);
    } catch {
      return plain;
    }
  }
}

type Got =
  | { readonly kind: "refused"; readonly answer: Refused }
  /** Nothing to apply: a 304, or the text that was read last time. */
  | { readonly kind: "same"; readonly state: FeedState }
  | { readonly kind: "text"; readonly text: string; readonly state: Omit<FeedState, "refreshMs"> };

type ReadText = { readonly ok: true; readonly calendars: readonly CalObject[]; readonly dropped: readonly DroppedComponent[] } | Refused;

/** The reader with its ceilings named. `makeReader` is the door; a test lowers a ceiling here to see it hold. */
export function makeIcsReader(deps: AdapterDeps, limits: IcsLimits): CalendarReader {
  async function ask(c: Connection, since: FeedState | null, signal: AbortSignal): Promise<Got> {
    const addresses = c.credential.kind === "address" ? subscriptionAddresses(c.credential.url()) : null;
    if (addresses === null) return { kind: "refused", answer: refuse("address_invalid") };
    let answer: HttpAnswer = { arrived: false, reason: "address_invalid" };
    let from = "";
    for (const address of addresses) {
      from = addressKey(address);
      // A validator belongs to the address it came from.
      const validators = since !== null && since.from === from && (since.etag !== null || since.lastModified !== null) ? { etag: since.etag, lastModified: since.lastModified } : null;
      answer = await deps.http.request(address, { method: "GET", headers: { accept: ACCEPT }, body: null, auth: null, validators, signal });
      // Only an address this deployment does not fetch as typed is asked once more, over https. Never the other way round.
      if (answer.arrived || answer.reason !== "address_not_allowed") break;
    }
    if (!answer.arrived) return { kind: "refused", answer: refuse(answer.reason) };

    // After a redirect the answer's validators are another address's, and are not kept for this one.
    const etag = answer.hops === 0 ? keptValidator(answer.header("etag")) : null;
    const lastModified = answer.hops === 0 ? keptValidator(answer.header("last-modified")) : null;
    if (answer.status === 304) {
      // Without a reading before it there is nothing a 304 could mean.
      if (since === null) return { kind: "refused", answer: refuse("unreadable") };
      const mine = since.from === from;
      return { kind: "same", state: { from, etag: etag ?? (mine ? since.etag : null), lastModified: lastModified ?? (mine ? since.lastModified : null), hash: since.hash, refreshMs: since.refreshMs } };
    }
    if (answer.status !== 200) {
      const reason = refusalOf(answer.status);
      return { kind: "refused", answer: refuse(reason, reason === "throttled" || reason === "unavailable" ? retryAfterMs(answer, deps.clock) : null) };
    }
    const hash = hashOf(answer.body);
    if (since !== null && since.hash === hash) return { kind: "same", state: { from, etag, lastModified, hash, refreshMs: since.refreshMs } };
    return { kind: "text", text: readBody(answer.body, answer.header("content-type")), state: { from, etag, lastModified, hash } };
  }

  /** The text as the calendars it holds. What it is called on the way decides nothing: a text with no calendar in it is no calendar. */
  function calendarsOf(text: string): ReadText {
    const read = readCalendars(text, limits.read);
    if (read.ok) return read;
    if (read.reason === "not_a_calendar") return refuse("not_a_calendar");
    return { ...refuse(TOO_MUCH.has(read.reason) ? "too_large" : "unreadable"), read: read.reason };
  }

  /**
   * Every event as an item, with the stored object it belongs to: the events of one UID, and the
   * definition of each zone they name that only the file knows. `null` when the definitions
   * carried would come to more than they may.
   */
  function objectsOf(calendars: readonly CalObject[], dropped: readonly DroppedComponent[]): Pick<ChangePage, "items" | "left"> | null {
    // The file's definitions by name as written: a time names its zone letter for letter. Names are
    // at most a zone name long (the reader holds that), and no more than the first few are looked at.
    const defined = new Map<string, Component>();
    for (const calendar of calendars) {
      for (const zone of componentsOf(calendar.tree, "VTIMEZONE")) {
        const name = propertyOf(zone, "TZID")?.value.trim() ?? "";
        if (name !== "" && !defined.has(name) && defined.size < MAX_FEED_ZONE_DEFINITIONS) defined.set(name, zone);
      }
    }
    // A zone the platform knows is read by the platform's rules, which are kept current; a file's
    // copy of them is as old as the file. So only a definition nobody else has travels on.
    const carried = new Map<string, { readonly component: Component; readonly chars: number } | null>();
    const carry = (name: string): { readonly component: Component; readonly chars: number } | null => {
      const zone = defined.get(name);
      if (zone === undefined) return null;
      let held = carried.get(name);
      if (held === undefined) {
        const written = deps.zones.offsetAt(name, 0) === null ? writeComponent(zone) : null;
        held = written !== null && written.ok ? { component: zone, chars: written.text.length } : null;
        carried.set(name, held);
      }
      return held;
    };

    // By the UID as written, each at most a UID long (the reader holds that); no more of them than the text has events.
    const groups: { readonly uid: string | null; readonly events: CalEvent[] }[] = [];
    const byUid = new Map<string, number>();
    for (const calendar of calendars) {
      for (const event of calendar.events) {
        const at = event.uid === null ? undefined : byUid.get(event.uid);
        if (at !== undefined) groups[at]!.events.push(event);
        else {
          if (event.uid !== null) byUid.set(event.uid, groups.length);
          groups.push({ uid: event.uid, events: [event] });
        }
      }
    }

    // The core's reading of the definitions, so a name the file escaped gains its decoded alias.
    const definitions = zoneDefinitionsOf({ name: "VCALENDAR", properties: [], components: [...defined.values()] });
    const items: ChangeItem[] = [];
    const left: { id: string; reason: LeftReason }[] = dropped.map((d, i) => ({ id: `${d.name === "" ? "component" : d.name}#${i + 1}`, reason: d.reason }));
    let zoneChars = 0;
    for (const [nth, group] of groups.entries()) {
      const zones = new Set<Component>();
      const note = (t: EventTime | null): void => {
        const zone = t !== null && t.kind === "zoned" ? carry(t.tzid) : null;
        if (zone !== null && !zones.has(zone.component)) {
          zones.add(zone.component);
          zoneChars += zone.chars;
        }
      };
      for (const event of group.events) {
        note(event.start);
        note(event.end);
        note(event.recurrenceId);
        for (const time of event.excluded) note(time);
        for (const added of event.added) {
          note(added.start);
          note(added.end);
        }
      }
      if (zoneChars > limits.maxZoneTextChars) return null;
      const written = writeComponent({ name: "VCALENDAR", properties: [line("VERSION", "2.0"), line("PRODID", PRODID)], components: [...zones, ...group.events.map((e) => e.component)] });
      if (!written.ok) {
        left.push({ id: group.uid ?? `no-uid#${nth + 1}`, reason: "unreadable" });
        continue;
      }
      // A file's event has no version of its own: its text's hash says whether it changed.
      const version = hashOf(written.text);
      // An event with no UID is told from one reading to the next by nothing but its text.
      const id = group.uid ?? `no-uid:${version}`;
      for (const event of inKnownZones(group.events, definitions, deps.zones)) items.push({ kind: "upsert", id, version, event, text: written.text });
    }
    return { items, left };
  }

  const page = (unchanged: boolean, found: Pick<ChangePage, "items" | "left">, state: FeedState): Answer<ChangePage> => ({
    ok: true,
    value: { mode: "whole", unchanged, items: found.items, left: found.left, cursor: { kind: "end", token: tokenOf(state) }, expanded: null, refreshMs: state.refreshMs },
  });

  return {
    provider: "ics",

    // An address is not a sign-in: whether it opens is what a first look at the calendar says.
    async checkSignIn() {
      return refuse("unsupported");
    },

    async listCalendars(c, signal) {
      const got = await ask(c, null, signal);
      if (got.kind === "refused") return got.answer;
      if (got.kind === "same") return refuse("unreadable");
      const read = calendarsOf(got.text);
      if (!read.ok) return read;
      const info = calendarInfo(read.calendars[0]!);
      // A combined feed may name its calendar or state its zone only on a later block: scan the blocks in file order, keeping the first usable value of each.
      let name = shown(info.name, MAX_CALENDAR_NAME_CHARS);
      let zone = info.timezone;
      for (let i = 1; (name === null || zone === null) && i < read.calendars.length; i++) {
        const next = calendarInfo(read.calendars[i]!);
        name ??= shown(next.name, MAX_CALENDAR_NAME_CHARS);
        zone ??= next.timezone;
      }
      return { ok: true, value: [{ id: CALENDAR_ID, name, color: shown(info.color, MAX_COLOR_CHARS), writable: false, byToken: false, zone }] };
    },

    async readChanges(c, _calendar, since, _page, signal) {
      const got = await ask(c, stateOf(since), signal);
      if (got.kind === "refused") return got.answer;
      if (got.kind === "same") return page(true, { items: [], left: [] }, got.state);
      const read = calendarsOf(got.text);
      if (!read.ok) return read;
      const found = objectsOf(read.calendars, read.dropped);
      if (found === null) return refuse("too_large");
      return page(false, found, { ...got.state, refreshMs: refreshAcross(read.calendars) });
    },
  };
}

/** A subscription's reader. The request port handed in is the one for a host a person named. */
export const makeReader = (deps: AdapterDeps): CalendarReader => makeIcsReader(deps, { read: DEFAULT_LIMITS, maxZoneTextChars: MAX_CALENDAR_TEXT_CHARS });
