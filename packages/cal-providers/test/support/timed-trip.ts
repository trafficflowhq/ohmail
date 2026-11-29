import {
  expandSeries,
  instant,
  instantOf,
  intlZones,
  parseRRule,
  seriesOf,
  wall,
  zoned,
  type CalEvent,
} from "@ohmail/cal-core";
import { expect } from "vitest";
import type { EventDraft } from "../../src/port.js";

const zone = "Europe/Zurich";
const start = zoned(wall(2026, 11, 20, 18), zone);
const end = zoned(wall(2026, 11, 22, 11), zone);
const guest = ["guest", "example.test"].join("@");

export const timedTrip = {
  start,
  end,
  summary: "Weekend trip",
  rule: parseRRule("FREQ=WEEKLY;COUNT=2")!,
  attendees: [{ email: guest, name: "Guest", optional: false }],
} satisfies Partial<EventDraft>;

export function expectTimedTrip(event: CalEvent | undefined) {
  expect(event).toMatchObject({ start, end, summary: timedTrip.summary, attendees: [{ email: guest }] });
  if (!event) return;
  const zones = intlZones();
  const series = seriesOf([event], zones)[0]!;
  const { occurrences } = expandSeries(
    series,
    { startMs: Date.UTC(2026, 10, 20), endMs: Date.UTC(2026, 11, 1), viewerZone: zone },
    zones,
  );
  expect(occurrences).toMatchObject([
    { start, end },
    { start: zoned(wall(2026, 11, 27, 18), zone), end: zoned(wall(2026, 11, 29, 11), zone) },
  ]);
}

export const autumnTrip = {
  ...timedTrip,
  start: zoned(wall(2026, 10, 24, 22, 30), zone),
  end: instant(Date.UTC(2026, 9, 25, 1, 30)),
};

export function expectAutumnTrip(event: CalEvent | undefined) {
  expect(event).toMatchObject({
    start: autumnTrip.start,
    summary: timedTrip.summary,
    attendees: [{ email: guest }],
  });
  const zones = intlZones();
  expect(
    event?.end && event.end.kind !== "date" && event.end.kind !== "floating" && instantOf(event.end, zones),
  ).toEqual(autumnTrip.end);
  const series = seriesOf([event!], zones)[0]!;
  const { occurrences } = expandSeries(
    series,
    { startMs: Date.UTC(2026, 9, 24), endMs: Date.UTC(2026, 10, 2), viewerZone: zone },
    zones,
  );
  expect(occurrences).toHaveLength(2);
  expect(occurrences.map(({ start }) => start)).toEqual([
    autumnTrip.start,
    zoned(wall(2026, 10, 31, 22, 30), zone),
  ]);
  expect(
    occurrences.map(({ end }) =>
      end.kind === "zoned" || end.kind === "instant" ? instantOf(end, zones) : null,
    ),
  ).toEqual([autumnTrip.end, instant(Date.UTC(2026, 10, 1, 2, 30))]);
}
