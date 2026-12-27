/**
 * An imported meeting keeps a link in the standard CONFERENCE property (as a URI, or after an
 * unusable tel one) and the mapper reads it. Google's conference property still comes first where
 * both are present; the event's own URL first of all.
 */
import { DEFAULT_LIMITS, eventOf, intlZones, readCalendar } from "@ohmail/cal-core";
import type { ChangeItem } from "@ohmail/cal-providers";
import { describe, expect, it } from "vitest";
import { rowsOfObject } from "../src/calendar/index.js";

const zones = intlZones();
const MEET = "https://meet.example.invalid/v";
const GOOGLE = "https://meet.example.invalid/g";
const VIDEO = `CONFERENCE;VALUE=URI;FEATURE=VIDEO:${MEET}`;

function eventText(extra: readonly string[]): string {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//x//EN",
    "BEGIN:VEVENT",
    "UID:summit",
    "DTSTAMP:20261114T100000Z",
    "DTSTART:20261119T080000Z",
    "DTEND:20261119T090000Z",
    ...extra,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

function rowOf(text: string) {
  const parsed = readCalendar(text, DEFAULT_LIMITS);
  if (!parsed.ok) throw new Error("unreadable");
  const item: Extract<ChangeItem, { kind: "upsert" }> = {
    kind: "upsert",
    id: "e.ics",
    version: '"1"',
    event: eventOf(parsed.calendar.events[0]!.component),
    text,
    portableCopy: true,
  };
  const mapped = rowsOfObject([item], { zones, ownAddresses: new Set() });
  if (!mapped.ok) throw new Error(mapped.reason);
  if (mapped.rows.length !== 1) throw new Error("not one row");
  return mapped.rows[0]!;
}

describe("the meeting link of a standard CONFERENCE property", () => {
  const plain = rowOf(eventText([]));
  const asRow = (extra: readonly string[], link: string | null): void => {
    const text = eventText(extra);
    expect(rowOf(text)).toEqual({ ...plain, values: { ...plain.values, original: text, callLink: link } });
  };

  it("is the https link of a video property, past an unusable tel one", () => {
    asRow([VIDEO], MEET);
    asRow(["CONFERENCE:tel:123", `CONFERENCE:${MEET}`], MEET);
  });

  it("stays behind Google's conference property where both are present", () => {
    asRow([`CONFERENCE:${MEET}`, `X-GOOGLE-CONFERENCE:${GOOGLE}`], GOOGLE);
  });
});
