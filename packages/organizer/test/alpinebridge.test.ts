/**
 * A Teams meeting imported from Outlook keeps its join link in the Microsoft meeting URL property;
 * the mapper reads it, after an unusable tel one. Google's and the standard conference properties
 * still come first where both are present.
 */
import { DEFAULT_LIMITS, eventOf, intlZones, readCalendar } from "@ohmail/cal-core";
import type { ChangeItem } from "@ohmail/cal-providers";
import { describe, expect, it } from "vitest";
import { rowsOfObject } from "../src/calendar/index.js";

const zones = intlZones();
const MEET = "https://meet.example.invalid/v";
const JOIN = "https://teams.example.invalid/l/meetup-join/weekly";
const TEAMS = "X-MICROSOFT-SKYPETEAMSMEETINGURL";
const VIDEO = `CONFERENCE;VALUE=URI;FEATURE=VIDEO:${MEET}`;

function eventText(extra: readonly string[]): string {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//x//EN",
    "BEGIN:VEVENT",
    "UID:bridge",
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

describe("the join link of a Microsoft meeting URL property", () => {
  const plain = rowOf(eventText([]));
  const asRow = (extra: readonly string[], link: string | null): void => {
    const text = eventText(extra);
    expect(rowOf(text)).toEqual({ ...plain, values: { ...plain.values, original: text, callLink: link } });
  };

  it("is the https link of the meeting URL property, past an unusable tel one", () => {
    asRow([`${TEAMS}:${JOIN}`], JOIN);
    asRow([`${TEAMS}:tel:123`, `${TEAMS}:${JOIN}`], JOIN);
  });

  it("stays behind the standard and Google conference properties", () => {
    asRow([VIDEO, `${TEAMS}:${JOIN}`], MEET);
    asRow([], null);
    asRow([`${TEAMS}:tel:123`], null);
  });
});
