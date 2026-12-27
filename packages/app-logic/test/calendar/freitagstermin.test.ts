import { describe, expect, it } from "vitest";
import { readQuickEntry } from "../../src/calendar/quick-entry.js";

const today = "2026-11-10";
const options = { today, zoneOf: () => undefined };

const slices = (line: string, result: ReturnType<typeof readQuickEntry>) =>
  result?.marks.map(([from, to]) => line.slice(from, to));

describe("a time followed by am and a weekday", () => {
  it("reads a 24-hour time with a Friday date, not an am suffix", () => {
    const line = "Termin 14:30 am Freitag";
    const result = readQuickEntry(line, options);
    expect(result).toMatchObject({
      title: "Termin",
      day: "2026-11-13",
      allDay: false,
      from: 870,
      to: 930,
    });
    expect(slices(line, result)).toEqual(["14:30", "am Freitag"]);
  });

  it("reads midnight from am Freitag as a clock, not a date word", () => {
    const line = "Termin 00:15 am Freitag";
    expect(readQuickEntry(line, options)).toMatchObject({
      title: "Termin",
      day: "2026-11-13",
      allDay: false,
      from: 15,
      to: 75,
    });
    expect(slices(line, readQuickEntry(line, options))).toEqual(["00:15", "am Freitag"]);
  });

  it("keeps am as the morning half before a weekday", () => {
    const line = "Call 9:30 am Friday";
    const result = readQuickEntry(line, options);
    expect(result).toMatchObject({
      title: "Call",
      day: "2026-11-13",
      allDay: false,
      from: 570,
      to: 630,
    });
    expect(slices(line, result)).toEqual(["9:30 am", "Friday"]);
  });
});
