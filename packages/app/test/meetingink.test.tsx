/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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

/** One all-day event on the reader's list, with the title the case is about. */
const row = (title: string | null): TodayRow => ({
  id: "a",
  ref: { event: "a", occurrence: null, day: "2026-12-21" },
  title,
  hue: "neutral",
  day: "2026-12-21",
  startMinute: null,
  allDay: true,
  now: false,
  toAnswer: false,
});

function titleOf(row: TodayRow, withDay: boolean, lang: Lang): string {
  const { result } = renderHook(() => useRowOf(), {
    wrapper: ({ children }) => (
      <TextProvider locale={lang} messages={WORDS[lang]} timeZone="UTC">
        {children}
      </TextProvider>
    ),
  });
  return result.current(row, withDay).title;
}

afterEach(cleanup);

describe("the calendar beside mail names an invisible meeting title", () => {
  it("names a title made only of invisible characters in each language", () => {
    expect(titleOf(row("\u200b"), true, "en")).toBe("Untitled event");
    expect(titleOf(row(" \u2060 "), false, "de")).toBe("Termin ohne Titel");
  });

  it("still says Busy when the calendar only says busy", () => {
    expect(titleOf(row(null), true, "en")).toBe("Busy");
  });
});
