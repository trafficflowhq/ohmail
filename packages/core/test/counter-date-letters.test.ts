import { describe, expect, it } from "vitest";
import { readLetterInvitation } from "../src/invitation-mail.js";

/**
 * A COUNTER whose date carries lower-case t or z still keeps its proposal, and an ordinary later
 * DTSTART still wins over a mixed-case one.
 */

const counter = (dtstart: readonly string[]) =>
  readLetterInvitation([{
    id: "1", contentType: "text/calendar",
    text: ["BEGIN:VCALENDAR", "METHOD:COUNTER", "BEGIN:VEVENT", "UID:meet", ...dtstart, "END:VEVENT", "END:VCALENDAR"]
      .map((l) => `${l}\r\n`).join(""),
  }]);

const instant = (value: string) => ({ kind: "instant" as const, value });

describe("a counter with lower-case date letters", () => {
  it("keeps the proposal when DTSTART's t and z are lower-case, seconds included", () => {
    const got = counter(["DTSTART:20261201t103015z", "DTEND:20261201T113000Z"]);
    expect(got?.startRaw).toBe("20261201T103015Z");
    expect(got?.proposal).toEqual({ start: instant("20261201T103015Z"), end: instant("20261201T113000Z") });
  });

  it("keeps the same proposal when DTEND is lower-case and minute-shaped", () => {
    const got = counter(["DTSTART:20261201T103000Z", "DTEND:20261201t1130z"]);
    expect(got?.proposal).toEqual({ start: instant("20261201T103000Z"), end: instant("20261201T113000Z") });
  });

  it("an ordinary later DTSTART still wins over a mixed-case one", () => {
    const got = counter(["DTSTART:20261201t120000z", "DTSTART:20261201T103000Z", "DTEND:20261201T113000Z"]);
    expect(got?.proposal).toEqual({ start: instant("20261201T103000Z"), end: instant("20261201T113000Z") });
  });
});