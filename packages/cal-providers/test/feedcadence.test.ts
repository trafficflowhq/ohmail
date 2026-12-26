/**
 * A combined feed states the refresh interval on a calendar that is not the first. The interval the
 * file asks for still stands, held inside the floor and the ceiling; it is not lost to the default.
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
const CALENDAR = { id: "subscription" };
const PAGE = { limit: 250, cursor: null, window: null };
const ADDRESS = "https://feeds.example.test/cadence.ics";

/** One whole-day calendar block, holding one event; the wish stands before the event only when named. */
function block(uid: string, summary: string, wish: string | null): string {
  const head = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    ...(wish === null ? [] : [`REFRESH-INTERVAL;VALUE=DURATION:${wish}`]),
  ];
  return [
    ...head,
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `SUMMARY:${summary}`,
    "DTSTAMP:20261201T000000Z",
    "DTSTART;VALUE=DATE:20261202",
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .map((l) => `${l}\r\n`)
    .join("");
}

/** The page for one feed of two blocks, read through a port that hands back these bytes and dials nothing. */
async function readOf(body: string) {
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
  return reader.readChanges(subscription(ADDRESS), CALENDAR, null, PAGE, never);
}

describe("the interval a later calendar of one feed states", () => {
  it("takes the second calendar's one-hour wish when the first says nothing", async () => {
    const answer = await readOf(block("first", "first", null) + block("second", "second", "PT1H"));
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.items.length).toBe(2);
    expect(answer.value.refreshMs).toBe(3_600_000);
  });

  it("keeps the first calendar's twelve-hour wish over the second's one-hour one", async () => {
    const answer = await readOf(block("first", "first", "PT12H") + block("second", "second", "PT1H"));
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.items.length).toBe(2);
    expect(answer.value.refreshMs).toBe(43_200_000);
  });
});
