import type { AttachmentWire } from "@ohmail/wire";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { OhmailEngine } from "../src/engine.js";
import { calendarEventsOf } from "../src/index.js";
import type { EngineAdapter } from "../src/adapters/adapter.js";

/** A letter whose calendar part is UTF-16 in its own bytes: the utf-8 read yields a wrong text. */

beforeEach(() => {
  (globalThis as { URL: unknown }).URL = { createObjectURL: () => "blob:x", revokeObjectURL: () => {} };
});
afterEach(() => {
  delete (globalThis as { URL?: unknown }).URL;
});

const text = [
  "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:oak",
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

const marked = Buffer.from("\uFEFF" + text, "utf16le");

describe("a calendar part marked as UTF-16 in its own bytes", () => {
  it("the little-endian mark still yields one event", async () => {
    const engine = engineOver(Uint8Array.from(marked));
    try {
      await engine.loadCalendarTexts("m1");
      expect(calendarEventsOf(engine, "m1").map((e) => e.event.summary)).toEqual(["Café"]);
    } finally {
      engine.releaseAttachments("m1");
    }
  });

  it("the big-endian mark still yields one event", async () => {
    const engine = engineOver(Uint8Array.from(Buffer.from(marked).swap16()));
    try {
      await engine.loadCalendarTexts("m1");
      expect(calendarEventsOf(engine, "m1").map((e) => e.event.summary)).toEqual(["Café"]);
    } finally {
      engine.releaseAttachments("m1");
    }
  });

  it("plain utf-8 stays the same text and one event", async () => {
    const engine = engineOver(Uint8Array.from(Buffer.from(text)));
    try {
      await engine.loadCalendarTexts("m1");
      expect(calendarEventsOf(engine, "m1").map((e) => e.event.summary)).toEqual(["Café"]);
      expect(engine.calendarTextsOf("m1").get("x")).toBe(text);
    } finally {
      engine.releaseAttachments("m1");
    }
  });
});