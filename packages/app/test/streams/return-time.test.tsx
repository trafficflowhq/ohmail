/** @vitest-environment jsdom */
/**
 * A Resurface row names the day its letter is back on the reader's own calendar: today's as today with the hour, every
 * other day as before, and the word turns with midnight while the list stands open.
 */
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { letter, mountPiles, pilesOf } from "./world.js";

const LETTER = letter("r1", { subject: "Kiln service" });
const at = (month: number, day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2026, month - 1, day, hour, minute));

let was: string | undefined;
const zoneIs = (zone: string) => void (process.env.TZ = zone);

beforeEach(() => {
  was = process.env.TZ;
  zoneIs("Europe/Zurich");
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  if (was === undefined) delete process.env.TZ;
  else process.env.TZ = was;
});

function rowAt(now: Date, back: Date, lang: "en" | "de" = "en") {
  vi.setSystemTime(now);
  mountPiles({
    piles: pilesOf({ resurface: [LETTER] }, back.toISOString()),
    letters: [LETTER],
    at: "#/resurface",
    lang,
  });
}

const shows = (words: string) => expect(screen.getAllByText(words).length).toBeGreaterThan(0);

describe("when a Resurface row is back", () => {
  /* 01:00 on 26 December in Zurich, and 09:00 the same morning. */
  const small = at(12, 26, 0);
  const morning = at(12, 26, 8);

  it.each([
    ["en", "Today 09:00", "Today 15:30"],
    ["de", "Heute 09:00", "Heute 15:30"],
  ] as const)(
    "in the small hours the coming morning is today, as is the afternoon (%s)",
    (lang, nine, half) => {
      rowAt(small, morning, lang);
      shows(nine);
      cleanup();
      rowAt(small, at(12, 26, 14, 30), lang);
      shows(half);
    },
  );

  it.each([
    ["en", "Today 09:00 · Unread"],
    ["de", "Heute 09:00 · Ungelesen"],
  ] as const)(
    "the row's own button says the day and the hour, once, beside read or unread (%s)",
    (lang, said) => {
      rowAt(small, morning, lang);
      const row = screen.getByRole("button", { name: /: Kiln service$/ });
      expect(row.getAttribute("aria-description")).toBe(said);
      expect(row.getAttribute("aria-label")).not.toMatch(/09:00/);
    },
  );

  it("another day keeps its weekday and date, and yesterday its word", () => {
    rowAt(small, at(12, 27, 8));
    shows("Sun 27 Dec 09:00");
    cleanup();
    rowAt(small, at(12, 25, 8));
    shows("yesterday 09:00");
  });

  it("the same booking is another day where the reader's calendar stands elsewhere", async () => {
    zoneIs("America/New_York");
    rowAt(small, morning);
    shows("Sat 26 Dec 03:00");
    cleanup();
    await Promise.resolve(); // the device's zone is read once a turn, and it changes between two of them
    zoneIs("Pacific/Auckland");
    rowAt(small, morning, "de");
    shows("Heute 21:00");
  });

  it("an open list says today once midnight has passed", () => {
    /* 23:59 on 25 December in Zurich. */
    rowAt(at(12, 25, 22, 59), morning);
    shows("Sat 26 Dec 09:00");
    act(() => void vi.advanceTimersByTime(60_000));
    shows("Today 09:00");
  });

  it("on both nights the clocks change the coming morning is today", () => {
    /* 00:30 on 25 October, before the clocks go back; 00:30 on 29 March, before they go forward. */
    rowAt(at(10, 24, 22, 30), at(10, 25, 8));
    shows("Today 09:00");
    cleanup();
    rowAt(at(3, 28, 23, 30), at(3, 29, 7));
    shows("Today 09:00");
  });
});
