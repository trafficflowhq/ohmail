/**
 * One appointment, followed through repeated reminder changes. Reminders are drawn and each added
 * twice, so only distinct minutes ring; the leads must always be the ascending minutes seen, until
 * the event turns ineligible for a moment. Each turn yields no leads at all, and restoring the
 * inputs brings the same sorted list back.
 */
import { describe, expect, it } from "vitest";
import { eventRings, ringingLeads, type RungCalendar, type RungEvent } from "@ohmail/client-engine";
import type { CalendarAlarm, CalendarAnswer, CalendarEventStatus } from "@ohmail/wire";

/** The leads a step may draw: zero minutes, a quarter hour, half an hour, an hour. */
const LEADS = [0, 5, 30, 60] as const;
/** The turns the story makes the event ineligible by, one drawn per step. */
const TURNS = ["the calendar hidden", "the invitation held back", "the status cancelled", "the answer declined"] as const;

/** The story's draws: one number from 0 to n-1 per call, from the same seeded generator each run. */
function drawsFrom(seed: number): (n: number) => number {
  let s = seed >>> 0;
  return (n) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 4294967296) * n);
  };
}

function rungEvent(
  alarms: readonly CalendarAlarm[],
  over: { status?: CalendarEventStatus; myAnswer?: CalendarAnswer | null; heldBack?: boolean } = {},
): RungEvent {
  return {
    status: over.status ?? "confirmed",
    myAnswer: over.myAnswer ?? null,
    heldBack: over.heldBack ?? false,
    alarms,
  };
}

const shown: RungCalendar = { shown: true };
const hidden: RungCalendar = { shown: false };

describe("the reminder leads, followed through repeated changes", () => {
  it("an appointment with reminders thirty, five, thirty rings by five then thirty only", () => {
    const alarms: CalendarAlarm[] = [
      { minutesBefore: 30, method: "notice" },
      { minutesBefore: 5, method: "notice" },
      { minutesBefore: 30, method: "notice" },
    ];
    expect(ringingLeads(rungEvent(alarms), shown)).toEqual([5, 30]);
  });

  it("a tentative appointment rings by its notice reminders too", () => {
    const alarms: CalendarAlarm[] = [{ minutesBefore: 60, method: "notice" }];
    const event = rungEvent(alarms, { status: "tentative" });
    expect(eventRings(event, shown)).toBe(true);
    expect(ringingLeads(event, shown)).toEqual([60]);
  });

  for (const seed of [21, 22]) {
    it(`the drawn reminders keep to the ascending minutes seen, seed ${seed}`, () => {
      const draw = drawsFrom(seed);
      const alarms: CalendarAlarm[] = [];
      const seen = new Set<number>();
      const ascending = (): number[] => [...seen].sort((a, b) => a - b);

      // The forced opening: thirty, five, thirty, each twice, must give five then thirty.
      for (const first of [30, 5, 30]) {
        alarms.push(
          { minutesBefore: first, method: "notice" },
          { minutesBefore: first, method: "notice" },
        );
        seen.add(first);
      }
      expect(ringingLeads(rungEvent(alarms), shown), `seed ${seed}, forced opening`).toEqual([5, 30]);

      for (let step = 0; step < 32; step += 1) {
        const where = `seed ${seed}, step ${step}`;
        const lead = LEADS[draw(LEADS.length)]!;
        alarms.push(
          { minutesBefore: lead, method: "notice" },
          { minutesBefore: lead, method: "notice" },
        );
        seen.add(lead);
        if (step === 0) {
          // The first step stands on a hidden calendar: no leads at all.
          expect(ringingLeads(rungEvent(alarms), hidden), `${where}, hidden calendar`).toEqual([]);
          continue;
        }
        // Shown again: every drawn minute joins the ascending seen ones, duplicates only once.
        expect(ringingLeads(rungEvent(alarms), shown), `${where}, shown`).toEqual(ascending());

        const turn = draw(TURNS.length);
        const turnedEvent: RungEvent = {
          status: turn === 2 ? "cancelled" : "confirmed",
          myAnswer: turn === 3 ? "declined" : null,
          heldBack: turn === 1,
          alarms,
        };
        const turnedCalendar = turn === 0 ? hidden : shown;
        expect(eventRings(turnedEvent, turnedCalendar), `${where}, ${TURNS[turn]}`).toBe(false);
        expect(ringingLeads(turnedEvent, turnedCalendar), `${where}, ${TURNS[turn]}`).toEqual([]);

        // The turn was temporary: restoring the inputs returns the same sorted leads.
        expect(ringingLeads(rungEvent(alarms), shown), `${where}, restored`).toEqual(ascending());
      }
    });
  }
});