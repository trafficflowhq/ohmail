/**
 * A subscription whose zone definition carries a name with a comma: the file writes the TZID
 * escaped (`Club\,East`) while the event names the zone decoded (`Club,East`). The event's time
 * must resolve through the core's own alias rules, which a second literal definition of the same
 * decoded name outranks.
 */
import { intlZones, instantOf } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { makeReader } from "../src/ics/index.js";
import type { CalendarReader, ChangeItem, Connection } from "../src/port.js";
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
const ADDRESS = "https://feeds.example.test/feed-clock.ics";

/** The definition as written in the file: the name with its comma escaped, one hour east, no change. */
const ESCAPED_ZONE = [
  "BEGIN:VTIMEZONE\r\n",
  "TZID:Club\\,East\r\n",
  "BEGIN:STANDARD\r\n",
  "DTSTART:20200101T000000\r\n",
  "TZOFFSETFROM:+0200\r\n",
  "TZOFFSETTO:+0200\r\n",
  "END:STANDARD\r\n",
  "END:VTIMEZONE\r\n",
];

/** A second definition under the decoded name written plainly: one hour east, no change. */
const LITERAL_ZONE = [
  "BEGIN:VTIMEZONE\r\n",
  "TZID:Club,East\r\n",
  "BEGIN:STANDARD\r\n",
  "DTSTART:20200101T000000\r\n",
  "TZOFFSETFROM:+0100\r\n",
  "TZOFFSETTO:+0100\r\n",
  "END:STANDARD\r\n",
  "END:VTIMEZONE\r\n",
];

/** One event at ten in the morning of the last day of the year in that zone, read through a port that dials nothing. */
async function startOf(extra: readonly string[]): Promise<{ kind: "instant"; epochMs: number } | null> {
  const body = Buffer.from(
    [
      "BEGIN:VCALENDAR\r\n",
      "VERSION:2.0\r\n",
      ...ESCAPED_ZONE,
      ...extra,
      "BEGIN:VEVENT\r\n",
      "UID:a\r\n",
      "DTSTAMP:20261201T000000Z\r\n",
      'DTSTART;TZID="Club,East":20261226T100000\r\n',
      "END:VEVENT\r\n",
      "END:VCALENDAR\r\n",
    ].join(""),
  );
  const http: HttpPort = {
    request: async (url) => ({
      arrived: true,
      status: 200,
      header: () => null,
      body: new Uint8Array(body),
      location: null,
      url,
      hops: 0,
    }),
  };
  const reader: CalendarReader = makeReader({ http, clock, zones });
  const answer = await reader.readChanges(subscription(ADDRESS), CALENDAR, null, PAGE, never);
  if (!answer.ok) throw new Error(`refused: ${answer.reason}`);
  const upsert = answer.value.items.find(
    (item): item is Extract<ChangeItem, { kind: "upsert" }> => item.kind === "upsert",
  );
  const start = upsert?.event.start ?? null;
  if (start === null || (start.kind !== "zoned" && start.kind !== "instant")) return null;
  return instantOf(start, zones);
}

describe("a subscription zone whose name holds a comma", () => {
  it("resolves the event's time by the definition's decoded alias", async () => {
    expect(await startOf([])).toEqual({ kind: "instant", epochMs: Date.UTC(2026, 11, 26, 8) });
  });

  it("keeps a literal definition of the same decoded name ahead of the alias", async () => {
    expect(await startOf(LITERAL_ZONE)).toEqual({ kind: "instant", epochMs: Date.UTC(2026, 11, 26, 9) });
  });
});
