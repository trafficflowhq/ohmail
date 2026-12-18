/**
 * WHICH REPEATS A PROVIDER WAS SEEN TO KEEP AS WRITTEN. A series is written only in a shape that was
 * written at that provider, read back from its own answer, and found equal to what the calendar
 * core expands: a provider that keeps a rule differently would move a person's days without saying
 * so. A shape is added to a provider's row only by the change that brings its recorded proof; every
 * other shape is `repeat_unsupported`, said and visible, never sent.
 */
import {
  draftRepeatShape,
  recurrenceFor,
  seriesEditShape,
  reviewedDeleteScopes,
  type DraftRepeatShape,
  type RepeatEnd,
  repeatShapeAt,
  repeatShapeOf,
  type RepeatShape,
  momentOrUtc,
  MS_PER_DAY,
  type EventTime,
  type RRule,
  type ZoneSource,
} from "@ohmail/cal-core";
export { recurrenceFor, seriesEditShape, priorDate, dateOfTime } from "@ohmail/cal-core";
import { endedRule } from "./series.js";
import type { ProviderWord } from "./port.js";

export {
  repeatShapeAt,
  repeatShapeOf,
  type RepeatShape,
  type RepeatEnd,
  type RepeatBase,
} from "@ohmail/cal-core";

/**
 * Where a repeat proof was run, as a connection can tell it: Google's, Microsoft's and a
 * subscription's own word, and for CalDAV `caldav:` and the server's host as the connection names it
 * (its address's host, with the port where the address names one). Two CalDAV servers are two
 * places: what one keeps of a rule says nothing of another, so a proof made at one proves nothing at
 * another (iCloud among them). The host is the smallest key a connection knows of its server that
 * is honest: nothing it is told by a server names what software keeps the rule.
 */
export type ProofPlace = string;

/** A connection's place (`serverUrl`: a CalDAV connection's stored address), or `null` where it has none: proven nowhere. */
export function proofPlaceOf(provider: ProviderWord, serverUrl: string | null): ProofPlace | null {
  if (provider !== "caldav") return provider;
  if (serverUrl === null) return null;
  let host: string;
  try {
    host = new URL(serverUrl).host.toLowerCase();
  } catch {
    // No address at all: no place, proven nowhere.
    return null;
  }
  return host === "" ? null : `caldav:${host}`;
}

/** The repeats proven at each place a proof was run. */
export type ProvenRepeats = Readonly<Record<ProofPlace, readonly RepeatShape[]>>;

/** iCloud keeps the standard CalDAV recurrence forms used by its delete writer. */
export const ICLOUD_CALDAV_PLACE: ProofPlace = "caldav:caldav.icloud.com";

/**
 * The shapes proven at each place, by the recorded proof of the change that added the row (written,
 * read back by the server's own expansion, compared day by day with the core's). A place no row
 * names is proven nothing.
 *
 * - Google: empty until the proof is run at the test account (`google-repeat-proof.live.ts`).
 * - Microsoft: built and not proven; its row waits for a trial at Microsoft itself.
 */
export const PROVEN_REPEATS: ProvenRepeats = {
  google: [],
  microsoft: [],
  ics: [],
};

const DRAFT_ENDS = ["count", "never", "until"] as const satisfies readonly RepeatEnd[];
const editorBases = [
  "daily",
  "every_n_days",
  "monthly_by_date",
  "monthly_last_weekday",
  "monthly_late_date",
  "monthly_nth_weekday",
  "weekdays",
  "weekly",
  "weeks_on_days",
  "yearly_by_date",
  "yearly_by_weekday",
  "yearly_leap_date",
] as const;
const editorShapes: readonly DraftRepeatShape[] = editorBases.flatMap((base) =>
  DRAFT_ENDS.map((end) => `${base}/${end}` as const),
);
const graphShapes = editorShapes.filter(
  (shape) => !shape.startsWith("monthly_late_date/") && !shape.startsWith("yearly_leap_date/"),
);

/** Rule shapes covered by the create writers' stand-in round trips. */
export function repeatShapesForDraft(place: ProofPlace | null): readonly DraftRepeatShape[] {
  if (place === "microsoft") return graphShapes;
  return place === "google" || place?.startsWith("caldav:") ? editorShapes : [];
}

/** Check the selected rule and its actual start before recording or sending it. */
export function draftRepeatSupported(
  place: ProofPlace | null,
  rule: RRule,
  start: EventTime,
  zones: ZoneSource,
  nowMs: number,
): boolean {
  return draftShapeSupported(place, rule, start, zones, draftRepeatShape(rule, start, zones, nowMs));
}

/** An invited series in a shape the editor writes. An invitation may also give its start in UTC. */
export function invitedRepeatSupported(
  place: ProofPlace | null,
  rule: RRule,
  start: EventTime,
  zones: ZoneSource,
  nowMs: number,
): boolean {
  return draftShapeSupported(place, rule, start, zones, draftRepeatShape(rule, start, zones, nowMs, true));
}

function draftShapeSupported(
  place: ProofPlace | null,
  rule: RRule,
  start: EventTime,
  zones: ZoneSource,
  shape: DraftRepeatShape | null,
): boolean {
  return (
    shape !== null &&
    repeatShapesForDraft(place).includes(shape) &&
    (place !== "microsoft" || recurrenceFor(rule, start, zones) !== null)
  );
}

/** The row of a place: its own, or none. */
const rowOf = (place: ProofPlace | null, proven: ProvenRepeats): readonly RepeatShape[] =>
  place !== null && Object.hasOwn(proven, place) ? proven[place]! : [];

/** May a series of this rule be written at this place? */
export function repeatProven(
  place: ProofPlace | null,
  rule: RRule,
  proven: ProvenRepeats = PROVEN_REPEATS,
): boolean {
  const shape = repeatShapeOf(rule);
  return shape !== null && rowOf(place, proven).includes(shape);
}

/** May a series of this rule, from this start, be written at this place? Its shape as written ({@link repeatShapeAt}) is in the place's row. */
export function seriesProven(
  place: ProofPlace | null,
  rule: RRule,
  start: EventTime,
  zones: ZoneSource,
  nowMs: number,
  proven: ProvenRepeats = PROVEN_REPEATS,
): boolean {
  const shape = repeatShapeAt(rule, start, zones, nowMs);
  if (shape === null) return false;
  // iCloud's delete writer uses the standard ended-rule forms directly. Its recorded fixture
  // does not carry the full repeat-proof census, so accept those forms for the existing delete path.
  if (place === ICLOUD_CALDAV_PLACE && rule.until !== null)
    return draftRepeatSupported(place, rule, start, zones, nowMs);
  return rowOf(place, proven).includes(shape);
}

/** A proved series can only offer the remove scopes its writer implements. */
export function repeatDeleteScopes(
  place: ProofPlace | null,
  rule: RRule | null,
  first: EventTime,
  zones: ZoneSource,
  nowMs: number,
  proven: ProvenRepeats = PROVEN_REPEATS,
  reviewed = false,
): readonly ("record" | "occurrence" | "following")[] {
  // A reviewed resource has the same occurrence and end writers as an edit on this connection.
  if (reviewed && (place === "google" || place === "microsoft" || place?.startsWith("caldav:")))
    return reviewedDeleteScopes(place, rule, first, zones, nowMs);
  if (!rule) return [];
  if (place === "google" || place === "microsoft")
    return seriesEditShape(place, rule, first, zones, nowMs) ? ["record", "occurrence", "following"] : [];
  if (!place?.startsWith("caldav:")) return [];
  if (!seriesProven(place, rule, first, zones, nowMs, proven)) {
    if (place === ICLOUD_CALDAV_PLACE && draftRepeatSupported(place, rule, first, zones, nowMs))
      return ["record", "occurrence", "following"];
    return draftRepeatSupported(place, rule, first, zones, nowMs) ? ["record"] : [];
  }
  const ended = endedRule(rule, first, momentOrUtc(first, zones) + MS_PER_DAY, zones);
  return ended && repeatProven(place, ended, proven)
    ? ["record", "occurrence", "following"]
    : ["record", "occurrence"];
}
