import { describe, it, expect } from "vitest";
import { normalizeMime } from "../src/mime.js";

describe("recognition of a mailed invitation with UTF-16 mark", () => {
  it("recognizes UTF-16LE with BOM as invitation", async () => {
    const ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:café-17\r\nDTSTART:20270101T090000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n\r\n";
    
    // UTF-16LE with BOM
    const utf16le = Buffer.from("\uFEFF" + ics, "utf16le");
    
    const base64 = utf16le.toString("base64");
    const letter = [
      "Content-Type: text/calendar; method=REQUEST",
      "Content-Transfer-Encoding: base64",
      "",
      base64,
      ""
    ].join("\r\n");
    
    const msg = await normalizeMime(letter);
    expect(msg.attachments).toHaveLength(1);
    expect(msg.calendar?.invitation).toMatchObject({ uid: "café-17", method: "REQUEST" });
  });

  it("recognizes UTF-16BE with BOM as invitation", async () => {
    const ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:café-17\r\nDTSTART:20270101T090000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n\r\n";
    
    // UTF-16BE with BOM (mark first, then swap16 on the utf16le encoding)
    const utf16be = Buffer.from("\uFEFF" + ics, "utf16le").swap16();
    
    const base64 = utf16be.toString("base64");
    const letter = [
      "Content-Type: text/calendar; method=REQUEST",
      "Content-Transfer-Encoding: base64",
      "",
      base64,
      ""
    ].join("\r\n");
    
    const msg = await normalizeMime(letter);
    expect(msg.attachments).toHaveLength(1);
    expect(msg.calendar?.invitation).toMatchObject({ uid: "café-17", method: "REQUEST" });
  });

  it("still recognizes UTF-8 with BOM as invitation", async () => {
    const ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:café-17\r\nDTSTART:20270101T090000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n\r\n";
    
    // UTF-8 with BOM
    const utf8bom = Buffer.from("\uFEFF" + ics, "utf8");
    
    const base64 = utf8bom.toString("base64");
    const letter = [
      "Content-Type: text/calendar; method=REQUEST",
      "Content-Transfer-Encoding: base64",
      "",
      base64,
      ""
    ].join("\r\n");
    
    const msg = await normalizeMime(letter);
    expect(msg.attachments).toHaveLength(1);
    expect(msg.calendar?.invitation).toMatchObject({ uid: "café-17", method: "REQUEST" });
  });

  it("the declared charset does not change the reading of marked UTF-16", async () => {
    const ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:café-17\r\nDTSTART:20270101T090000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n\r\n";
    
    // UTF-16LE with BOM but charset declares ISO-8859-1
    const utf16le = Buffer.from("\uFEFF" + ics, "utf16le");
    
    const base64 = utf16le.toString("base64");
    const letter = [
      "Content-Type: text/calendar; charset=ISO-8859-1; method=REQUEST",
      "Content-Transfer-Encoding: base64",
      "",
      base64,
      ""
    ].join("\r\n");
    
    const msg = await normalizeMime(letter);
    expect(msg.attachments).toHaveLength(1);
    expect(msg.calendar?.invitation).toMatchObject({ uid: "café-17", method: "REQUEST" });
  });
});