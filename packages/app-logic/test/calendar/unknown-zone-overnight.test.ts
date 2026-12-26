/**
 * An overnight meeting in a zone nobody knows keeps its opening day on the span, read from both its times.
 */
import { expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import { occurrencesIn } from "../../src/calendar/window.js";
import { calendarOf, event, ZURICH } from "./invitations/fixtures.js";

const SPAN = { year: 2026, month: 11, day: 18 };

function overnight(id: string, end: string) {
  return {
    record: event(id, "20261117", {
      repeat: null,
      start: { kind: "zoned", value: "20261117T230000", zone: "Customized Time Zone" },
      end: { kind: "zoned", value: end, zone: "Customized Time Zone" },
    }),
    waiting: null,
    refusal: null,
    refusedWriteId: null,
  };
}

it("shows both overnight meetings of the opening day and drops a midnight end", () => {
  const shown = occurrencesIn({
    events: [
      overnight("a", "20261118T013000"),
      overnight("b", "20261118T003000"),
      overnight("c", "20261118T000000"),
    ],
    calendars: [calendarOf({ zonesRead: true })],
    query: { from: SPAN, to: SPAN },
    zone: ZURICH,
    zones: intlZones(),
  }).shown.sort((x, y) => x.record.id.localeCompare(y.record.id));
  expect(
    shown.map(({ day, zoneUnknown, record, occurrence }) => [
      record.id,
      day,
      zoneUnknown,
      occurrence.start.kind,
      occurrence.end.kind,
    ]),
  ).toEqual([
    ["a", "2026-11-17", true, "floating", "floating"],
    ["b", "2026-11-17", true, "floating", "floating"],
  ]);
});
