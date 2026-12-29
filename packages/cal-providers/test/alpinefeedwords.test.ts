/**
 * A timetable from a legacy calendar server that declares windows-1252 or ISO-8859-1 and is
 * written in it: the accented words must come through whole, and a body that is UTF-8 anyway
 * keeps its text under the same label.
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
const ADDRESS = "https://feeds.example.test/shifts.ics";

/** One whole-day event whose SUMMARY is `summary`, as bytes in the given encoding. */
function feedBytes(summary: string, encoding: BufferEncoding): Buffer {
  const text = [
    "BEGIN:VCALENDAR\r\n",
    "VERSION:2.0\r\n",
    "BEGIN:VEVENT\r\n",
    "UID:one\r\n",
    "DTSTAMP:20261201T000000Z\r\n",
    "DTSTART;VALUE=DATE:20261228\r\n",
    `SUMMARY:${summary}\r\n`,
    "END:VEVENT\r\n",
    "END:VCALENDAR\r\n",
    "\r\n",
  ].join("");
  return Buffer.from(text, encoding);
}

/** The one event's summary, read through a port that hands back these bytes and this Content-Type only. */
async function summaryOf(body: Buffer, contentType: string): Promise<string | null> {
  const http: HttpPort = {
    request: async (url) => ({
      arrived: true,
      status: 200,
      header: (name: string) => (name === "content-type" ? contentType : null),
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

describe("a timetable that declares a legacy western encoding", () => {
  it("reads windows-1252 bytes under a quoted windows-1252 label", async () => {
    const body = feedBytes("Zürich \x96 Café", "latin1");
    expect(await summaryOf(body, 'text/calendar; charset="windows-1252"')).toBe("Zürich – Café");
  });

  it("reads ISO-8859-1 bytes under a bare ISO-8859-1 label", async () => {
    const body = feedBytes("Réunion à Genève", "latin1");
    expect(await summaryOf(body, "text/calendar; charset=ISO-8859-1")).toBe("Réunion à Genève");
  });

  it("keeps a UTF-8 body under the same ISO-8859-1 label", async () => {
    const body = feedBytes("Zürich – Café", "utf8");
    expect(await summaryOf(body, "text/calendar; charset=ISO-8859-1")).toBe("Zürich – Café");
  });
});
