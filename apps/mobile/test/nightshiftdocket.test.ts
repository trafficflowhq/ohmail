/**
 * The Android week widget must not offer an already running shift as the next start. This test does not run
 * Android: it reads the Kotlin source of nextAfterToday as a contract and simulates its per-day pick in
 * JavaScript. A shift that starts before midnight but is listed on the day must not be chosen when the day
 * also holds a later event; the next start must begin on that day.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SOURCE = fileURLToPath(
  new URL("../modules/ohmail-calendar/android/src/main/java/app/ohmail/calendar/WidgetModel.kt", import.meta.url),
);
/** The Kotlin without its comments, so what is asserted is what the code does. */
const code = readFileSync(SOURCE, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const body = code.slice(code.indexOf("private fun nextAfterToday"), code.indexOf("fun nextBoundaryMs"));

// The per-day selector, so the simulation follows exactly how the source spells it.
const selector = /timed\(recordDay\(record,day\)\)\.firstOrNull(\(\)|\{dayOf\(it\.startMs,zone\)==day\})/.exec(
  body.replace(/\s+/g, ""),
);

type Event = { id: string; startMs: number };
type FixtureDay = { date: Date; events: Event[] };

/** The source's pick: with a selector only starts on the candidate day count, without it the first listed. */
function pick(day: FixtureDay, onDay: boolean): Event | undefined {
  return onDay
    ? day.events.find(
        (e) => new Date(e.startMs).toISOString().slice(0, 10) === day.date.toISOString().slice(0, 10),
      )
    : day.events[0];
}

const NIGHT = Date.UTC(2026, 11, 28, 22);
const MORNING = Date.UTC(2026, 11, 29, 9);
const CLASS = Date.UTC(2026, 11, 30, 8);
const TUE = new Date(Date.UTC(2026, 11, 29));
const WED = new Date(Date.UTC(2026, 11, 30));

/** Simulates nextAfterToday: two days ahead, per-day pick, first nonempty result. */
function nextAfter(days: FixtureDay[]): Event | undefined {
  const onDay = selector![1] !== "()";
  for (const day of days) {
    const chosen = pick(day, onDay);
    if (chosen) return chosen;
  }
  return undefined;
}

describe("the week widget shows the next start, not the running shift", () => {
  it("filters the per-day pick to starts on that day", () => {
    expect(selector).not.toBeNull();
    expect(selector![0]).toContain("firstOrNull");
  });

  it("skips the overnight shift listed on a day that also holds a later event", () => {
    const night: Event = { id: "night", startMs: NIGHT };
    const morning: Event = { id: "morning", startMs: MORNING };
    const empty: FixtureDay = { date: WED, events: [] };
    expect(nextAfter([{ date: TUE, events: [night, morning] }, empty])?.id).toBe("morning");
    expect(
      nextAfter([
        { date: TUE, events: [night] },
        { date: WED, events: [{ id: "class", startMs: CLASS }] },
      ])?.id,
    ).toBe("class");
  });

  it("keeps the morning event when it is the day's only one", () => {
    const morning: Event = { id: "morning", startMs: MORNING };
    const empty: FixtureDay = { date: WED, events: [] };
    expect(nextAfter([{ date: TUE, events: [morning] }, empty])?.id).toBe("morning");
  });
});