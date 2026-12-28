/**
 * One occurrence of a series as a component of its own: what an edit of one day, or an answer to
 * one day, is made on, so that the series stays as it was.
 */
import { propertyOf, withProperty, type Component } from "../ical/component.js";
import { ANSWER_PARAMS, eventOf, withParam, type CalEvent } from "../ical/event.js";
import { sameName } from "../ical/lines.js";
import { timeOf, timeProperty } from "../ical/values.js";
import { isValidWall, resolveWall, wallIn } from "../time/arith.js";
import type { EventTime, ZoneSource } from "../time/types.js";
import { recurrenceKeyOf, recurrenceKeyString, type RecurrenceKey } from "./key.js";
import type { Occurrence } from "./series.js";

/**
 * The time a key names, written the way the series writes its own (`like`): what a RECURRENCE-ID for
 * it holds. On the series' own clock where that reading is one a calendar can write (the years 1 to
 * 9999), else as the instant: at either end of the calendar a zone's clock can show a year no text has.
 */
function timeOfKey(key: RecurrenceKey, like: EventTime, zones: ZoneSource): EventTime {
  if (key.kind === "date") return key.date;
  if (key.kind === "wall") return key.tzid === "" ? { kind: "floating", wall: key.wall } : { kind: "zoned", wall: key.wall, tzid: key.tzid };
  const shown = like.kind === "zoned" ? wallIn(key.epochMs, like.tzid, zones) : null;
  // The clock can show the same reading twice; the zoned id then names the earlier moment. Keep it
  // only while it resolves back to this moment, else write the moment itself.
  const back = shown !== null && like.kind === "zoned" ? resolveWall(shown, like.tzid, zones) : null;
  return shown !== null && like.kind === "zoned" && isValidWall(shown) && back === key.epochMs ? { kind: "zoned", wall: shown, tzid: like.tzid } : { kind: "instant", epochMs: key.epochMs };
}

/** What belongs to a series and not to one day of it. */
const NOT_OF_ONE_DAY = ["RRULE", "RDATE", "EXDATE", "EXRULE", "RECURRENCE-ID"];

/**
 * An occurrence as a component of its own: the lines of the component that describes it, without
 * the rule and the added and excluded dates, with the occurrence's id and its own start and end.
 * Beside its series it takes that day's place and no other. An occurrence that is such a component
 * already is that component. What was noted of invitees' answers to the series is not carried
 * over: it was not about this day.
 */
export function changedOccurrence(o: Occurrence, zones: ZoneSource): CalEvent {
  const base = o.event;
  if (base.recurrenceId !== null && !base.thisAndFuture) return base;
  const from = base.component;
  // One source line each for start and end: the first that reads, else the first by name. An empty
  // line before the real one must not stand where the real one was to be replaced.
  const source = (name: string) => from.properties.find((p) => sameName(p.name, name) && timeOf(p) !== null) ?? propertyOf(from, name);
  const startLine = source("DTSTART");
  const endLine = source("DTEND");
  const id = timeProperty("RECURRENCE-ID", timeOfKey(o.key, base.recurrenceId ?? base.start ?? o.start, zones));
  const kept = from.properties
    .filter(
      (p) =>
        !NOT_OF_ONE_DAY.some((name) => sameName(p.name, name)) &&
        (sameName(p.name, "DTSTART") || sameName(p.name, "DTEND") ? p === startLine || p === endLine : true),
    )
    .map((p) => (sameName(p.name, "ATTENDEE") ? ANSWER_PARAMS.reduce((line, name) => withParam(line, name, null), p) : p));
  const at = kept.findIndex((p) => sameName(p.name, "DTSTART"));
  let component: Component = { ...from, properties: at < 0 ? [...kept, id] : [...kept.slice(0, at), id, ...kept.slice(at)] };
  component = withProperty(component, "DTSTART", timeProperty("DTSTART", o.start, startLine?.params ?? []));
  // An added period may run past the series' own length: its end is written down, for the inherited DURATION would cut it short.
  const longPeriod = o.source === "rule" && endLine === null && base.added.some((a) => (a.end !== null || a.duration !== null) && recurrenceKeyString(recurrenceKeyOf(a.start, zones)) === recurrenceKeyString(o.key));
  if (endLine !== null) component = withProperty(component, "DTEND", timeProperty("DTEND", o.end, endLine.params ?? []));
  else if (longPeriod) component = withProperty(withProperty(component, "DURATION", null), "DTEND", timeProperty("DTEND", o.end));
  return eventOf(component);
}
