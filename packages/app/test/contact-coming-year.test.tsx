/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dayShort } from "@ohmail/app-logic/calendar";
import type { TodayRow } from "@ohmail/app-logic/calendar/beside";
import { useRowOf } from "../src/calmail/parts.js";
import { fillOver, TextProvider, type Messages } from "../src/text/index.js";
import calendarDe from "../messages/calendar.de.json" with { type: "json" };
import calendarEn from "../messages/calendar.en.json" with { type: "json" };
import calmailDe from "../messages/calmail.de.json" with { type: "json" };
import calmailEn from "../messages/calmail.en.json" with { type: "json" };

vi.mock("../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../src/frame/commands.js")>();
  return {
    ...real,
    useFrame: () => ({ commands: {} }) as unknown as ReturnType<typeof real.useFrame>,
  };
});

type Lang = "en" | "de";
const EN: Messages = { ...calmailEn, ...calendarEn };
const WORDS: Readonly<Record<Lang, Messages>> = {
  en: EN,
  de: fillOver(EN, { ...calmailDe, ...calendarDe }),
};

/** A timed event on the reader's list, on the day the case is about. */
const rowOn = (day: string): TodayRow => ({
  id: "a",
  ref: { event: "a", occurrence: null, day },
  title: null,
  hue: "neutral",
  day,
  startMinute: 540,
  allDay: false,
  now: false,
  toAnswer: false,
});

const TODAY = "2026-12-27";

function timeOf(row: TodayRow, withDay: boolean, today: string | undefined, lang: Lang): string {
  const { result } = renderHook(() => useRowOf(), {
    wrapper: ({ children }) => (
      <TextProvider locale={lang} messages={WORDS[lang]} timeZone="UTC">
        {children}
      </TextProvider>
    ),
  });
  return result.current(row, withDay, today).time;
}

afterEach(cleanup);

describe("Coming up gives January meetings the year of a mailed date", () => {
  it("names the year for a day outside the reader's year, in both languages", () => {
    const day = "2027-01-04";
    const expected = (lang: Lang) => `${dayShort(day, lang, TODAY.slice(0, 4))} 09:00`;
    expect(timeOf(rowOn(day), true, TODAY, "en")).toBe(expected("en"));
    expect(timeOf(rowOn(day), true, TODAY, "de")).toBe(expected("de"));
    expect(timeOf(rowOn(day), true, TODAY, "en")).toContain("2027");
    expect(timeOf(rowOn(day), true, TODAY, "de")).toContain("2027");
  });

  it("leaves a day in the reader's year without a year", () => {
    const day = "2026-12-30";
    const expected = (lang: Lang) => `${dayShort(day, lang)} 09:00`;
    expect(timeOf(rowOn(day), true, TODAY, "en")).toBe(expected("en"));
    expect(timeOf(rowOn(day), true, TODAY, "de")).toBe(expected("de"));
    expect(timeOf(rowOn(day), true, TODAY, "en")).not.toContain("2027");
    expect(timeOf(rowOn(day), true, TODAY, "de")).not.toContain("2027");
  });
});
