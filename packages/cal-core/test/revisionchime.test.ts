import { expect, test } from "vitest";
import { DEFAULT_LIMITS, intlZones, readCalendar, seriesOf } from "../src/index.js";

const CRLF = "\r\n";

const join = (lines: readonly string[]): string => [...lines, ""].join(CRLF);

function eventBlock(summary: string, stamps: readonly string[]): readonly string[] {
  return [
    "BEGIN:VEVENT",
    "UID:desk",
    "SEQUENCE:2",
    "DTSTART:20261230T100000Z",
    `SUMMARY:${summary}`,
    ...stamps,
    "END:VEVENT",
  ];
}

/** Each stamp name twice: a first value (empty in the failing shape), then the later real value. */
function stampPair(first: string, later: string): readonly string[] {
  return ["DTSTAMP", "CREATED", "LAST-MODIFIED"].flatMap((name) => [`${name}:${first}`, `${name}:${later}`]);
}

function calendarWith(newStamps: readonly string[], oldStamps: readonly string[]) {
  return join([
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    ...eventBlock("New", newStamps),
    ...eventBlock("Old", oldStamps),
    "END:VCALENDAR",
  ]);
}

const oldStamps: readonly string[] = [
  "DTSTAMP:20261228T100000Z",
  "CREATED:20261228T100000Z",
  "LAST-MODIFIED:20261228T100000Z",
];

test("a blank stamp before the real one still lets the newer version win", () => {
  const read = readCalendar(calendarWith(stampPair("", "20261228T110000Z"), oldStamps), DEFAULT_LIMITS);
  expect(read.ok).toBe(true);
  if (!read.ok) return;
  expect(read.calendar.events).toHaveLength(2);
  const newer = read.calendar.events.find((e) => e.summary === "New");
  expect(newer?.dtstamp?.epochMs).toBe(Date.UTC(2026, 11, 28, 11));
  expect(newer?.created?.epochMs).toBe(Date.UTC(2026, 11, 28, 11));
  expect(newer?.lastModified?.epochMs).toBe(Date.UTC(2026, 11, 28, 11));
  expect(seriesOf(read.calendar.events, intlZones())[0]!.master?.summary).toBe("New");
});

test("the first valid stamp stays, so the older version still wins", () => {
  const read = readCalendar(
    calendarWith(stampPair("20261228T080000Z", "20261228T110000Z"), oldStamps),
    DEFAULT_LIMITS,
  );
  expect(read.ok).toBe(true);
  if (!read.ok) return;
  expect(read.calendar.events).toHaveLength(2);
  const first = read.calendar.events.find((e) => e.summary === "New");
  expect(first?.dtstamp?.epochMs).toBe(Date.UTC(2026, 11, 28, 8));
  expect(first?.created?.epochMs).toBe(Date.UTC(2026, 11, 28, 8));
  expect(first?.lastModified?.epochMs).toBe(Date.UTC(2026, 11, 28, 8));
  expect(seriesOf(read.calendar.events, intlZones())[0]!.master?.summary).toBe("Old");
});
