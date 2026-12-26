import { describe, it, expect } from "vitest";
import { withoutCalendarBodies } from "../src/calendar-events.js";
import type { OhmailEngine } from "../src/engine.js";

/**
 * A calendar file that carries a second appointment: the strip must keep it when it differs
 * from the other file's appointment, and cover it only when two such files are identical.
 */

const ics = (...titles: string[]): string =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    ...titles.flatMap((title) => [
      "BEGIN:VEVENT",
      `UID:${title}`,
      "DTSTART:20270101T090000Z",
      `SUMMARY:${title}`,
      "END:VEVENT",
    ]),
    "END:VCALENDAR",
  ].join("\r\n");

const file = (id: string) => ({ id, mimeType: "text/calendar" });

/** A fresh texts Map and a ready list stub, as the sister test uses. */
function stubEngine(texts: Map<string, string>, items: { id: string; mimeType: string }[]) {
  const engine = {
    attachmentsOf: () => ({ state: "ready" as const, items }),
    calendarTextsOf: () => texts,
  };
  return engine as unknown as Pick<OhmailEngine, "attachmentsOf" | "calendarTextsOf">;
}

const strip = (texts: Map<string, string>, items: { id: string; mimeType: string }[]) =>
  withoutCalendarBodies(stubEngine(texts, items), "m", items).map((i) => i.id);

describe("a calendar file with a second appointment", () => {
  it("one file with two events and another with one stay both, however the single one differs", () => {
    expect(strip(new Map([["a", ics("Oak")], ["b", ics("Oak", "Pine")]]), [file("a"), file("b")])).toEqual([
      "a",
      "b",
    ]);
    expect(strip(new Map([["a", ics("Oak", "Elm")], ["b", ics("Oak", "Pine")]]), [file("a"), file("b")])).toEqual([
      "a",
      "b",
    ]);
  });

  it("two identical two-event files cover one another, keeping only the first", () => {
    expect(strip(new Map([["a", ics("Oak", "Pine")], ["b", ics("Oak", "Pine")]]), [file("a"), file("b")])).toEqual([
      "a",
    ]);
  });
});