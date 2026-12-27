import { describe, it, expect } from "vitest";
import { parseIcsEvent } from "../src/ics.js";

/** A one-event invitation with CRLF lines, as an emailed invite arrives. */
function invite(lines: string[]): string {
  return [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "DTSTART:20261229T130000Z",
    ...lines,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}

describe("a folded invitation keeps its notes' tail", () => {
  it("unfolds a folded DESCRIPTION past one drawn line and keeps the escaped newline and the room", () => {
    const ev = parseIcsEvent(invite([`DESCRIPTION:${"x".repeat(1000)}\\n`, " Room 7"]))!;
    expect(ev.description).toBe(`${"x".repeat(1000)}\nRoom 7`);
  });

  it("cuts the description at the notes limit and the location at its own", () => {
    const ev = parseIcsEvent(
      invite([`DESCRIPTION:${"x".repeat(32001)}`, `LOCATION:${"y".repeat(1001)}`]),
    )!;
    expect(ev.description).toBe(`${"x".repeat(31999)}…`);
    expect(ev.location).toBe(`${"y".repeat(999)}…`);
  });
});