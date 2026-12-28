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

describe("A UTF-16 calendar cut of one final byte", () => {
  const cases = [
    { name: "little-endian", bytes: Buffer.from(ics, "utf16le").subarray(0, -1) },
    { name: "big-endian", bytes: Buffer.from(ics, "utf16le").swap16().subarray(0, -1) }
  ] as const;

  for (const c of cases) {
    it(`keeps the invitation when the ${c.name} part loses its last byte`, async () => {
      const msg = await normalizeMime(letterOf(c.bytes));
      expect(msg.attachments).toHaveLength(1);
      expect(msg.calendar?.invitation).toMatchObject({ uid: "café-17", method: "REQUEST" });
    });
  }

  it("keeps the invitation in the complete UTF-8 part", async () => {
    const msg = await normalizeMime(letterOf(Buffer.from(ics, "utf8")));
    expect(msg.attachments).toHaveLength(1);
    expect(msg.calendar?.invitation).toMatchObject({ uid: "café-17", method: "REQUEST" });
  });
});