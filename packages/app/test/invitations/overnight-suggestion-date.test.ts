import { describe, it, expect } from "vitest";
import { whenOf } from "../../src/invitations/words.js";
import { dayShort, dayLong } from "@ohmail/app-logic/calendar";

describe("overnight meeting date", () => {
  const day = "2026-11-16";
  const today = "2026-11-16";
  const textStub = (key: string, vars?: Record<string, string>) =>
    key === "span" && vars ? `${vars.from}–${vars.to}` : key;

  it("names the end day for Monday 23:00 to Tuesday 01:00 in en and de", () => {
    const span = {
      first: day,
      last: "2026-11-17",
      allDay: false,
      startMinute: 1380,
      endMinute: 60,
    };

    const en = whenOf(span, day, today, "en", textStub);
    const mondayEn = dayShort(day, "en", "2026");
    const tuesdayEn = dayShort("2026-11-17", "en", "2026");
    expect(en).toBe(`${mondayEn}, 23:00–${tuesdayEn}, 01:00`);

    const de = whenOf(span, day, today, "de", textStub);
    const mondayDe = dayShort(day, "de", "2026");
    const tuesdayDe = dayShort("2026-11-17", "de", "2026");
    expect(de).toBe(`${mondayDe}, 23:00–${tuesdayDe}, 01:00`);
  });

  it("names the next day when the end is midnight after the last day", () => {
    const span = {
      first: day,
      last: day,
      allDay: false,
      startMinute: 1380,
      endMinute: 1440,
    };

    const en = whenOf(span, day, today, "en", textStub, true);
    const mondayLong = dayLong(day, "en", "2026");
    const tuesdayLong = dayLong("2026-11-17", "en", "2026");
    expect(en).toBe(`${mondayLong}, 23:00–${tuesdayLong}, 00:00`);
  });

  it("keeps a one-day meeting to one day", () => {
    const span = {
      first: day,
      last: day,
      allDay: false,
      startMinute: 540,
      endMinute: 600,
    };

    const en = whenOf(span, day, today, "en", textStub);
    const mondayEn = dayShort(day, "en", "2026");
    expect(en).toBe(`${mondayEn}, 09:00–10:00`);
  });
});
