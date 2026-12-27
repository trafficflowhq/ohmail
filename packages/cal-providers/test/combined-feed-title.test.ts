/**
 * A combined feed's name comes from the first calendar that names one: a later block's name stands
 * when the first has none, and a first name too long to show is no name at all.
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
const ADDRESS = "https://feeds.example.test/title.ics";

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

describe("the name a combined feed shows", () => {
  it("takes the second calendar's name when the first states none", async () => {
    const answer = await listed(
      block("first", ["X-WR-TIMEZONE:Europe/Zurich"]) +
        block("second", ["X-WR-CALNAME:School holidays", "X-WR-TIMEZONE:Europe/London"]),
    );
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value).toEqual([
      {
        id: "subscription",
        name: "School holidays",
        color: null,
        writable: false,
        byToken: false,
        zone: "Europe/Zurich",
      },
    ]);
  });

  it("keeps the first calendar's name over a later one", async () => {
    const answer = await listed(
      block("first", ["X-WR-CALNAME:City"]) + block("second", ["X-WR-CALNAME:School holidays"]),
    );
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.ok && answer.value[0]!.name).toBe("City");
  });

  it("walks past a first name too long to show to the next calendar's name", async () => {
    const answer = await listed(
      block("first", [`X-WR-CALNAME:${"x".repeat(1_025)}`]) +
        block("second", ["X-WR-CALNAME:School holidays"]),
    );
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.ok && answer.value[0]!.name).toBe("School holidays");
  });
});
