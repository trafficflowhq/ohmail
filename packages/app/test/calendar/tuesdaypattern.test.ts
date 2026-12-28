import { describe, expect, it } from "vitest";
import { repeatOnDay } from "../../src/calendar/repeat.js";

describe("moving a repeat off Tuesday keeps its weekday shape", () => {
  const from = "2027-01-12";
  const to = "2027-01-13";

  it("follows the single weekday with the week start kept", () => {
    expect(repeatOnDay("FREQ=WEEKLY;BYDAY=TU;WKST=SU", from, to)).toBe("FREQ=WEEKLY;BYDAY=WE;WKST=SU");
  });

  it("keeps a monthly position at the same weekday when the month number changes", () => {
    expect(repeatOnDay("FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2;COUNT=4", from, to)).toBe(
      "FREQ=MONTHLY;COUNT=4;BYDAY=2WE",
    );
  });

  it("leaves a repeat of several chosen days alone", () => {
    expect(repeatOnDay("FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;WKST=SU", from, to)).toBe(
      "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;WKST=SU",
    );
  });
});
