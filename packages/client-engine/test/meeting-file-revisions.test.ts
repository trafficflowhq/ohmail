import { describe, it, expect } from "vitest";
import { calendarEventsOf, withoutCalendarBodies } from "../src/calendar-events.js";
import type { OhmailEngine } from "../src/engine.js";

/**
 * Two attached calendar files of one meeting (same UID) at different revisions: a person saving
 * the meeting must not lose the newer one to the strip, and the tiles still draw the newest.
 */

const ics = (sequence: string | null): string =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:desk",
    ...(sequence === null ? [] : [`SEQUENCE:${sequence}`]),
    "DTSTART:20261227T090000Z",
    "SUMMARY:Desk",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

const file = (id: string) => ({ id, mimeType: "text/calendar" });

/** A fresh texts Map and a ready list stub per case, stable across reads so the caches hold. */
function stubEngine(texts: Map<string, string>, items: { id: string; mimeType: string }[]) {
  const engine = {
    attachmentsOf: () => ({ state: "ready" as const, items }),
    calendarTextsOf: () => texts,
  };
  return engine as unknown as Pick<OhmailEngine, "attachmentsOf" | "calendarTextsOf">;
}

describe("two revisions of the same meeting file", () => {
  it("sequences one and two keep both files in the strip, and the tiles draw the newer", () => {
    const items = [file("a"), file("b")];
    const engine = stubEngine(new Map([["a", ics("1")], ["b", ics("2")]]), items);
    expect(withoutCalendarBodies(engine, "m", items).map((i) => i.id)).toEqual(["a", "b"]);
    expect(calendarEventsOf(engine, "m", true).map((e) => e.partId)).toEqual(["b"]);
  });

  it("a missing sequence and zero are one revision apart, so both stay and the zeroed wins", () => {
    const items = [file("a"), file("b")];
    const engine = stubEngine(new Map([["a", ics(null)], ["b", ics("0")]]), items);
    expect(withoutCalendarBodies(engine, "m", items).map((i) => i.id)).toEqual(["a", "b"]);
    expect(calendarEventsOf(engine, "m", true).map((e) => e.partId)).toEqual(["b"]);
  });

  it("the same sequence in both files is one revision: the strip keeps the first, one event", () => {
    const items = [file("a"), file("b")];
    const engine = stubEngine(new Map([["a", ics("1")], ["b", ics("1")]]), items);
    expect(withoutCalendarBodies(engine, "m", items).map((i) => i.id)).toEqual(["a"]);
    expect(calendarEventsOf(engine, "m", true).map((e) => e.partId)).toEqual(["a"]);
  });
});