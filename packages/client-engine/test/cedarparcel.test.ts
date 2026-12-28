import { describe, it, expect } from "vitest";
import { calendarEventsOf, withoutCalendarBodies } from "../src/calendar-events.js";
import type { OhmailEngine } from "../src/engine.js";

/**
 * One meeting exported twice without advancing SEQUENCE: a moved start or a changed room still
 * makes the two files two copies a person saves, so the strip keeps both.
 */

const ics = (start: string, room: string): string =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:workshop",
    "SEQUENCE:0",
    `DTSTART:${start}`,
    "SUMMARY:Workshop",
    `LOCATION:${room}`,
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

describe("a reschedule that reuses the revision number", () => {
  it("a moved start keeps both files in the strip, and one card still draws", () => {
    const items = [file("a"), file("b")];
    const engine = stubEngine(
      new Map([["a", ics("20270115T090000Z", "Room 2")], ["b", ics("20270115T100000Z", "Room 2")]]),
      items,
    );
    expect(withoutCalendarBodies(engine, "m", items).map((i) => i.id)).toEqual(["a", "b"]);
    expect(calendarEventsOf(engine, "m", true).map((e) => e.partId)).toEqual(["a"]);
  });

  it("a changed room keeps both files in the strip, and one card still draws", () => {
    const items = [file("a"), file("b")];
    const engine = stubEngine(
      new Map([["a", ics("20270115T090000Z", "Room 2")], ["b", ics("20270115T090000Z", "Room 3")]]),
      items,
    );
    expect(withoutCalendarBodies(engine, "m", items).map((i) => i.id)).toEqual(["a", "b"]);
    expect(calendarEventsOf(engine, "m", true).map((e) => e.partId)).toEqual(["a"]);
  });

  it("identical exports stay one copy: the strip keeps the first, one card draws", () => {
    const items = [file("a"), file("b")];
    const engine = stubEngine(new Map([["a", ics("20270115T090000Z", "Room 2")], ["b", ics("20270115T090000Z", "Room 2")]]), items);
    expect(withoutCalendarBodies(engine, "m", items).map((i) => i.id)).toEqual(["a"]);
    expect(calendarEventsOf(engine, "m", true).map((e) => e.partId)).toEqual(["a"]);
  });
});