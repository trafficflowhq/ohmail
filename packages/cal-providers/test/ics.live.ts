import { intlZones } from "@ohmail/cal-core";
import { nodeHostResolver } from "@trafficflow/core/net";
import { expect } from "vitest";
import { makeReader } from "../src/ics/index.js";
import { namedHostRequest, type HttpPort } from "../src/request/index.js";
import type { Connection } from "../src/port.js";
import { suite } from "./support/night.ts";
import { recorded } from "./support/recorded-http.ts";
const FEEDS: [string, string][] = [
  ["a mail program's Swiss holidays", "https://www.thunderbird.net/media/caldata/autogen/SwissHolidays.ics"],
  [
    "Google's holidays, typed as webcal",
    "webcal://calendar.google.com/calendar/ical/en.usa%23holiday%40group.v.calendar.google.com/public/basic.ics",
  ],
];

const holidays = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Bench//EN",
  ...Array.from({ length: 51 }, (_, i) => [
    "BEGIN:VEVENT",
    "UID:holiday-" + i,
    "DTSTART;VALUE=DATE:" + new Date(Date.UTC(2027, 0, i + 1)).toISOString().slice(0, 10).replaceAll("-", ""),
    "SUMMARY:Holiday",
    "END:VEVENT",
  ]).flat(),
  "END:VCALENDAR",
  "",
].join("\r\n");
export const feeds = suite("ics", (n) => {
  const transport = n.fixture
    ? { request: async (url: string) => recorded(url, holidays) }
    : namedHostRequest({ resolver: nodeHostResolver, policy: { kind: "cloud" }, writes: false });
  const http: HttpPort = {
    request(url, o) {
      expect(o.method).toBe("GET");
      return n.stop.port(transport).request(url, o);
    },
  };
  const reader = makeReader({ http, clock: { now: () => Date.now() }, zones: intlZones() });
  const page = { limit: 250, cursor: null, window: null };
  return Object.fromEntries(
    FEEDS.map(([, address], i) => [
      i ? "webcal holidays" : "holidays",
      async () => {
        const subscription: Connection = {
          provider: "ics",
          credential: { kind: "address", url: () => address },
          start: null,
        };
        const signal = new AbortController().signal;
        const first = await reader.readChanges(subscription, { id: "subscription" }, null, page, signal);
        expect(first.ok).toBe(true);
        if (!first.ok) return;
        const events = first.value.items.filter((item) => item.kind === "upsert");
        const wholeDays = events.filter(
          (item) => item.kind === "upsert" && item.event.start?.kind === "date",
        ).length;
        const token = first.value.cursor.kind === "end" ? first.value.cursor.token : null;
        const again = await reader.readChanges(subscription, { id: "subscription" }, token, page, signal);
        const listed = await reader.listCalendars(subscription, signal);
        expect(events.length).toBeGreaterThan(50);
        expect(wholeDays).toBe(events.length);
        expect(first.value.left).toEqual([]);
        expect(again.ok).toBe(true);
        expect(listed.ok).toBe(true);
      },
    ]),
  );
});
