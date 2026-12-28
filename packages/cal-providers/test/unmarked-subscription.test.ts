/**
 * A feed that opens without a byte order mark but is UTF-16 anyway: an unmarked even length whose
 * first bytes read BEGIN:VCALENDAR in alternating pairs must still be read as utf-16; without
 * that shape the feed stays UTF-8.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { makeReader } from "../src/ics/index.js";
import type { CalendarReader, ChangeItem, ChangePage, Connection } from "../src/port.js";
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
const ADDRESS = "https://feeds.example.test/unmarked.ics";

/** The feed as a string: one whole-day event whose SUMMARY is Café. */
const TEXT = [
  "BEGIN:VCALENDAR\r\n",
  "VERSION:2.0\r\n",
  "BEGIN:VEVENT\r\n",
  "UID:one\r\n",
  "DTSTAMP:20261201T000000Z\r\n",
  "DTSTART;VALUE=DATE:20261228\r\n",
  "SUMMARY:Café\r\n",
  "END:VEVENT\r\n",
  "END:VCALENDAR\r\n",
  "\r\n",
].join("");

/** The same text with no mark at all: plain utf16le, and a big-endian copy that swaps the bytes. */
const unmarkedLe = (): Buffer => Buffer.from(TEXT, "utf16le");
const unmarkedBe = (): Buffer => Buffer.from(unmarkedLe()).swap16();

/** The one event's summary, read through a port that hands back these bytes and dials nothing. */
async function summaryOf(body: Buffer): Promise<string | null> {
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
  return upsert?.event.summary ?? null;
}

describe("a UTF-16 feed without a byte order mark", () => {
  it("reads an unmarked utf16le feed", async () => {
    expect(await summaryOf(unmarkedLe())).toBe("Café");
  });

  it("reads an unmarked utf16be feed", async () => {
    expect(await summaryOf(unmarkedBe())).toBe("Café");
  });

  it("keeps the same text as plain UTF-8", async () => {
    expect(await summaryOf(Buffer.from(TEXT, "utf8"))).toBe("Café");
  });
});
