/**
 * A UTF-16 feed that opens with a blank line before its header and carries no byte order mark:
 * the byte pairs before BEGIN:VCALENDAR must still name the byte order.
 */
import { intlZones } from "@ohmail/cal-core";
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
const ADDRESS = "https://feeds.example.test/blankline.ics";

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

/** The text with a blank CRLF line in front, in both byte orders and no mark. */
const blankLineLe = (): Buffer => Buffer.from(`\r\n${TEXT}`, "utf16le");
const blankLineBe = (): Buffer => Buffer.from(`\n${TEXT}`, "utf16le").swap16();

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

describe("a UTF-16 feed without a mark that opens with a blank line", () => {
  it("reads a utf16le feed with a CRLF line in front", async () => {
    expect(await summaryOf(blankLineLe())).toBe("Café");
  });

  it("reads a utf16be feed with an LF line in front", async () => {
    expect(await summaryOf(blankLineBe())).toBe("Café");
  });

  it("keeps the same text with a blank line as plain UTF-8", async () => {
    expect(await summaryOf(Buffer.from(`\r\n${TEXT}`, "utf8"))).toBe("Café");
  });
});
