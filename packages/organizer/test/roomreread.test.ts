/**
 * A meeting link survives an empty URL line or a mailto one standing before the usable one: the
 * mapper's walk remembers the first usable value per property name and skips the URL value it
 * already tried, so a later URL line can still give the link.
 */
import { DEFAULT_LIMITS, eventOf, intlZones, readCalendar } from "@ohmail/cal-core";
import type { ChangeItem } from "@ohmail/cal-providers";
import { describe, expect, it } from "vitest";
import { rowsOfObject } from "../src/calendar/index.js";

const zones = intlZones();
const MEET = "https://meet.example.invalid/v";
const GOOGLE = "https://meet.example.invalid/g";

function eventText(extra: readonly string[]): string {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//x//EN",
    "BEGIN:VEVENT",
    "UID:roomreread",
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

describe("a meeting link after an unusable URL line", () => {
  const plain = rowOf(eventText([]));
  const asRow = (extra: readonly string[], link: string | null): void => {
    const text = eventText(extra);
    expect(rowOf(text)).toEqual({ ...plain, values: { ...plain.values, original: text, callLink: link } });
  };

  it("keeps a link on a later URL line after an empty or mailto one", () => {
    asRow(["URL:", `URL:${MEET}`], MEET);
    asRow(["URL:mailto:desk", `URL:${MEET}`], MEET);
  });

  it("passes over a link that carries a sign-in, for the next one that can be opened", () => {
    const signedIn = MEET.replace("https://", "https://user:word@");
    asRow(["URL:", `URL:${signedIn}`, `URL:${MEET}`], MEET);
    asRow(["URL:", `URL:${signedIn}`], null);
  });

  it("stays behind Google's conference property where both are present", () => {
    asRow(["URL:", `URL:${MEET}`, `X-GOOGLE-CONFERENCE:${GOOGLE}`], GOOGLE);
  });
});
