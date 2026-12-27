/**
 * Editing an imported meeting's time keeps the chosen time and zone: when a new kind is written
 * back, inherited parameters written with padded names ("TZID ", " VALUE ") must go, because the
 * reader trims the name and would otherwise let the old zone or the old value form win.
 */
import { expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { propertyOf } from "../src/ical/component.js";
import { withTimes } from "../src/ical/event.js";
import { formatContentLine } from "../src/ical/lines.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { wall, zoned } from "../src/time/types.js";
import { oneEvent } from "./support.js";

const tokyoTen = zoned(wall(2026, 12, 28, 10), "Asia/Tokyo");
const written = (line: string): string => {
  const read = readCalendar(oneEvent([line]), DEFAULT_LIMITS);
  if (!read.ok) throw new Error(`not read: ${read.reason}`);
  const edited = withTimes(read.calendar.events[0]!, tokyoTen, null);
  return formatContentLine(propertyOf(edited.component, "DTSTART")!);
};

it("keeps the chosen zone when the original TZID parameter's name carries a padded space", () => {
  expect(written("DTSTART;TZID =Europe/Paris;X-N=abc:20261227T090000")).toBe(
    "DTSTART;X-N=abc;TZID=Asia/Tokyo:20261228T100000",
  );
});

it("keeps the chosen time when the original VALUE parameter's name carries padded spaces", () => {
  expect(written("DTSTART; VALUE =DATE;X-N=abc:20261227")).toBe(
    "DTSTART;X-N=abc;TZID=Asia/Tokyo:20261228T100000",
  );
});

it("leaves a line written without padding as it is", () => {
  expect(written("DTSTART;TZID=Europe/Paris;X-N=abc:20261227T090000")).toBe(
    "DTSTART;X-N=abc;TZID=Asia/Tokyo:20261228T100000",
  );
});

it("reads the edited event back as the very time handed in", () => {
  const read = readCalendar(oneEvent(["DTSTART;TZID =Europe/Paris;X-N=abc:20261227T090000"]), DEFAULT_LIMITS);
  if (!read.ok) throw new Error(`not read: ${read.reason}`);
  const edited = withTimes(read.calendar.events[0]!, tokyoTen, null);
  const bare = readCalendar(oneEvent(["DTSTART; VALUE =DATE;X-N=abc:20261227"]), DEFAULT_LIMITS);
  if (!bare.ok) throw new Error(`not read: ${bare.reason}`);
  const fromDate = withTimes(bare.calendar.events[0]!, tokyoTen, null);
  expect([edited.start, fromDate.start]).toEqual([tokyoTen, tokyoTen]);
});
