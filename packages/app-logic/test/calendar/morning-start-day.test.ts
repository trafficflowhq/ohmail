/**
 * THE MORNING SUMMARY AFTER AN OVERNIGHT EVENT: the first named start is today's appointment, not the evening the
 * overnight one began, and the overnight one still counts and lists.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { CalendarSnapshot } from "@ohmail/client-engine";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord } from "@ohmail/wire";
import { calendarSnapshotOf, type SnapshotInput } from "../../src/calendar/alerts/index.js";
import { OWN, ZURICH, calendarOf, event } from "./invitations/fixtures.js";

const zones = intlZones();
/** Monday 16 November 2026, 05:00 UTC — an hour before the summary's minute. */
const NOW = Date.UTC(2026, 10, 16, 5);

const held = (record: CalendarEventRecord): EventWithWrites => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});
const zurich = (day: string, clock: string) => ({
  kind: "zoned" as const,
  value: `${day}T${clock}`,
  zone: ZURICH,
});

function snapshotOf(
  records: readonly CalendarEventRecord[],
  over: Partial<SnapshotInput> = {},
): CalendarSnapshot {
  const made = calendarSnapshotOf({
    events: records.map(held),
    calendars: [calendarOf()],
    zone: ZURICH,
    zones,
    nowMs: NOW,
    showTitles: true,
    acts: [],
    scope: "mb-1",
    alertsOn: true,
    widgetTitles: true,
    summaryOn: true,
    summaryAt: 420,
    ownAddresses: [OWN],
    ...over,
  });
  if (made === null) throw new Error("no snapshot was made");
  return made;
}

describe("the morning after an overnight event", () => {
  it("names today's appointment, not the evening the overnight one began", () => {
    const s = snapshotOf(
      [
        event("night", "20261115", {
          start: zurich("20261115", "230000"),
          end: zurich("20261116", "080000"),
        }),
        event("desk", "20261116"),
      ],
      { widgetPresentation: { titles: true } },
    );
    expect(s.summary).toMatchObject({
      events: 2,
      first: { hour: 9, minute: 0, day: "today" },
    });
    // The overnight one stays in today's agenda and in its widget.
    expect(s.days[0]!.events.map((e) => e.eventId)).toContain("night");
    expect(s.days[0]!.events.find((e) => e.eventId === "night")!.widget).toBeDefined();
  });

  it("names nothing with the overnight one alone, and today's nine with the appointment alone", () => {
    const alone = snapshotOf([
      event("night", "20261115", {
        start: zurich("20261115", "230000"),
        end: zurich("20261116", "080000"),
      }),
    ]);
    expect(alone.summary).toMatchObject({ events: 1, first: null });

    const desk = snapshotOf([event("desk", "20261116")]);
    expect(desk.summary).toMatchObject({
      events: 1,
      first: { hour: 9, minute: 0, day: "today" },
    });
  });
});
