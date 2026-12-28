/**
 * A combined feed's only zone stands from the block that states it: a first block without a
 * timezone does not erase a later block's, and a first zone stays over a later one.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { makeReader } from "../src/ics/index.js";
import type { CalendarReader, Connection } from "../src/port.js";
import type { HttpPort } from "../src/request/index.js";

const zones = intlZones();
const clock = { now: () => Date.parse("2026-12-01T08:00:00Z") };
const never = new AbortController().signal;

const subscription = (url: string): Connection => ({
  provider: "ics",
  credential: { kind: "address", url: () => url },
  start: null,
});
const ADDRESS = "https://feeds.example.test/zone.ics";

/** One whole-day calendar block with the given header lines, spread after VERSION. */
function block(uid: string, head: string[]): string {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    ...head,
    "BEGIN:VEVENT",
    `UID:${uid}`,
    "SUMMARY:Something",
    "DTSTAMP:20261201T000000Z",
    "DTSTART;VALUE=DATE:20261202",
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .map((l) => `${l}\r\n`)
    .join("");
}

/** The listed calendars for one feed, read through a port that hands back these bytes and dials nothing. */
async function listed(body: string) {
  const http: HttpPort = {
    request: async (url) => ({
      arrived: true,
      status: 200,
      header: () => null,
      body: new TextEncoder().encode(body),
      location: null,
      url,
      hops: 0,
    }),
  };
  const reader: CalendarReader = makeReader({ http, clock, zones });
  return reader.listCalendars(subscription(ADDRESS), never);
}

describe("the zone a combined feed shows", () => {
  it("takes the second calendar's zone when the first states none", async () => {
    const answer = await listed(
      block("first one", ["NAME:Club"]) + block("second one", ["NAME:Club", "X-WR-TIMEZONE:Europe/London"]),
    );
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value).toEqual([
      {
        id: "subscription",
        name: "Club",
        color: null,
        writable: false,
        byToken: false,
        zone: "Europe/London",
      },
    ]);
  });

  it("keeps the first calendar's zone over a later one", async () => {
    const answer = await listed(
      block("first one", ["NAME:Club", "X-WR-TIMEZONE:Europe/Zurich"]) +
        block("second one", ["NAME:Club", "X-WR-TIMEZONE:Europe/London"]),
    );
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.ok && answer.value[0]!.zone).toBe("Europe/Zurich");
  });
});
