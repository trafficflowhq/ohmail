/**
 * A Google export keeps a meeting link in its own property (X-GOOGLE-CONFERENCE) and leaves the
 * event's URL empty or unusable. The mapper reads that property when the URL is no usable link,
 * and keeps the event's own URL where there is one.
 */
import { alarmKey, inviteeKey, storedAsIs, timesKey, type StoredRow } from "../src/calendar/apply.js";
import { DEFAULT_LIMITS, eventOf, intlZones, readCalendar } from "@ohmail/cal-core";
import type { ChangeItem } from "@ohmail/cal-providers";
import { describe, expect, it } from "vitest";
import { rowsOfObject } from "../src/calendar/index.js";

const zones = intlZones();
const MEET = "https://meet.example.invalid/kiln";
const ROOM = "https://example.invalid/room";
const CONFERENCE = `X-GOOGLE-CONFERENCE:${MEET}`;

function eventText(extra: readonly string[]): string {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//x//EN",
    "BEGIN:VEVENT",
    "UID:kiln",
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

describe("the meeting link of a Google export", () => {
  it("is Google's conference property where the event has no usable URL", () => {
    const alone = rowOf(eventText([CONFERENCE]));
    expect(alone.values.callLink).toBe(MEET);
    expect(alone.values.original).toBe(eventText([CONFERENCE]));
    const besideMailto = rowOf(eventText(["URL:mailto:host", CONFERENCE]));
    expect(besideMailto.values.callLink).toBe(MEET);
    expect(besideMailto.values.original).toBe(eventText(["URL:mailto:host", CONFERENCE]));
  });

  it("is written to an event stored before the link was read, at the same version", () => {
    const row = rowOf(eventText([CONFERENCE]));
    const { callLink: _link, ...older } = row.values;
    const stored = {
      ...older,
      alarms: alarmKey(row.alarms),
      invitees: inviteeKey(row.invitees),
      times: timesKey(row.values),
    } as unknown as StoredRow;
    expect(storedAsIs([row], [stored])).toBe(false);
    expect(storedAsIs([row], [{ ...stored, callLink: MEET }])).toBe(true);
  });

  it("keeps the event's own URL where there is one, and no link where neither is usable", () => {
    const plain = rowOf(eventText([]));
    const variants: readonly (readonly [readonly string[], string | null])[] = [
      [[], null],
      [["URL:mailto:host"], null],
      [["X-GOOGLE-CONFERENCE:http://example.invalid/room"], null],
      [[`URL:${ROOM}`], ROOM],
      [[`URL:${ROOM}`, CONFERENCE], ROOM],
    ];
    for (const [extra, link] of variants) {
      const text = eventText(extra);
      expect(rowOf(text)).toEqual({ ...plain, values: { ...plain.values, original: text, callLink: link } });
    }
  });
});
