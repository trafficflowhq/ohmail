import type { AttachmentWire } from "@ohmail/wire";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { OhmailEngine } from "../src/engine.js";
import { calendarEventsOf } from "../src/calendar-events.js";
import type { EngineAdapter } from "../src/adapters/adapter.js";

/** A mailed calendar export in an unmarked UTF-16 order: the utf-8 read alone sees only NULs. */

beforeEach(() => {
  (globalThis as { URL: unknown }).URL = { createObjectURL: () => "blob:x", revokeObjectURL: () => {} };
});
afterEach(() => {
  delete (globalThis as { URL?: unknown }).URL;
});

const text = [
  "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:maple-byte",
  "DTSTART:20270101T090000Z", "SUMMARY:Café", "END:VEVENT", "END:VCALENDAR", "",
].join("\r\n");

const wire = (sizeBytes: number): AttachmentWire => ({
  id: "x", filename: "visit.ics", contentType: "text/calendar", sizeBytes, inline: false,
  contentId: null, messageId: "m1",
});

function engineOver(bytes: Uint8Array) {
  const adapter: EngineAdapter = {
    sync: async () => ({ changes: [], cursor: "1", hasMore: false }) as never,
    mutate: async () => ({ changes: [], seq: null }),
    withdrawSend: async () => ({ outcome: "unsupported" as const }),
    fetchBody: async () => null,
    listAttachments: async () => [wire(bytes.length)],
    fetchAttachment: async () => new Blob([Uint8Array.from(bytes)], { type: "text/calendar" }),
  };
  return new OhmailEngine({ adapter });
}

describe("a calendar attachment in an unmarked byte order", () => {
  const cases = [
    { name: "little-endian without a mark", bytes: Uint8Array.from(Buffer.from(text, "utf16le")) },
    { name: "big-endian without a mark", bytes: Uint8Array.from(Buffer.from(text, "utf16le").swap16()) },
    { name: "plain utf-8", bytes: Uint8Array.from(Buffer.from(text, "utf8")) },
  ];

  it.each(cases)("the $name part still shows the meeting", async ({ bytes }) => {
    const engine = engineOver(bytes);
    try {
      await engine.loadCalendarTexts("m1");
      expect(calendarEventsOf(engine, "m1").map((e) => e.event.summary)).toEqual(["Café"]);
      expect(engine.calendarTextsOf("m1").get("x")).toBe(text);
    } finally {
      engine.releaseAttachments("m1");
    }
  });
});