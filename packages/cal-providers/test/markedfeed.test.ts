/**
 * A feed that opens with a UTF-16 byte order mark: the file must be read as the utf-16 it says,
 * in either byte order. Without a mark the feed stays UTF-8 as before.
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
const ADDRESS = "https://feeds.example.test/marked.ics";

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

/** The same text with a leading UTF-16 byte order mark; the big-endian copy swaps the bytes. */
function marked(order: "le" | "be"): Buffer {
  const body = Buffer.from(`\uFEFF${TEXT}`, "utf16le");
  return order === "le" ? body : Buffer.from(body).swap16();
}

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

describe("a feed with a UTF-16 byte order mark", () => {
  it("reads a utf-16le feed with its mark", async () => {
    expect(await summaryOf(marked("le"))).toBe("Café");
  });

  it("reads a utf-16be feed with its mark", async () => {
    expect(await summaryOf(marked("be"))).toBe("Café");
  });

  it("keeps the same text without a mark on UTF-8", async () => {
    expect(await summaryOf(Buffer.from(TEXT, "utf8"))).toBe("Café");
  });
});
