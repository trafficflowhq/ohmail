import { describe, it, expect } from "vitest";
import { normalizeMime } from "../src/mime.js";

const ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:café-17\r\nDTSTART:20270101T090000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n\r\n";

function letterOf(encoded: Buffer): string {
  return [
    "Content-Type: text/calendar; method=REQUEST",
    "Content-Transfer-Encoding: base64",
    "",
    encoded.toString("base64"),
    ""
  ].join("\r\n");
}

describe("An invitation mailed as UTF-16 without a byte order mark", () => {
  const cases = [
    { name: "unmarked UTF-16LE", bytes: Buffer.from(ics, "utf16le") },
    { name: "unmarked UTF-16BE", bytes: Buffer.from(ics, "utf16le").swap16() },
    { name: "unmarked UTF-8", bytes: Buffer.from(ics, "utf8") }
  ] as const;

  for (const c of cases) {
    it(`keeps the invitation in the ${c.name} part`, async () => {
      const msg = await normalizeMime(letterOf(c.bytes));
      expect(msg.attachments).toHaveLength(1);
      expect(msg.calendar?.invitation).toMatchObject({ uid: "café-17", method: "REQUEST" });
    });
  }
});