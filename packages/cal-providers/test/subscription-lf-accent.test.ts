/**
 * A server that folds at a lone newline: a fold put between the bytes of one character at an LF
 * alone must not leave the summary with replacement characters in it. A fold with CR LF before it
 * keeps working as before.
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
const ADDRESS = "https://feeds.example.test/lf-accent.ics";

const encoder = new TextEncoder();

/** A feed of one whole-day event whose SUMMARY carries `value`, folded after byte `after` of it with `fold`. */
function feed(value: string, after: number, fold: Buffer): Buffer {
  const head = Buffer.from(
    [
      "BEGIN:VCALENDAR\r\n",
      "VERSION:2.0\r\n",
      "BEGIN:VEVENT\r\n",
      "UID:one\r\n",
      "DTSTAMP:20261201T000000Z\r\n",
      "DTSTART;VALUE=DATE:20261228\r\n",
    ].join(""),
  );
  const bytes = encoder.encode(value);
  const summary = Buffer.concat([
    Buffer.from("SUMMARY:"),
    bytes.subarray(0, after),
    fold,
    bytes.subarray(after),
    Buffer.from("\r\n"),
  ]);
  return Buffer.concat([head, summary, Buffer.from("END:VEVENT\r\nEND:VCALENDAR\r\n")]);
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

describe("a fold at a lone newline", () => {
  it("keeps the characters a server split between their bytes", async () => {
    expect(await summaryOf(feed("Café", 4, Buffer.from("\n ")))).toBe("Café");
    expect(await summaryOf(feed("Sun 🌞", 6, Buffer.from("\n\t")))).toBe("Sun 🌞");
  });

  it("keeps a fold with CR LF before it working as before", async () => {
    expect(await summaryOf(feed("Café", 4, Buffer.from("\r\n ")))).toBe("Café");
  });
});
