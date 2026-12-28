import { describe, expect, it } from "vitest";
import { repeatOnDay } from "../../src/calendar/repeat.js";

describe("a numbered weekday keeps its number when its day moves", () => {
  it("stays the fourth weekday when the old day was also the last of its month", () => {
    expect(repeatOnDay("FREQ=MONTHLY;BYDAY=4TU;COUNT=4;WKST=SU", "2027-02-23", "2027-02-24")).toBe(
      "FREQ=MONTHLY;COUNT=4;BYDAY=4WE;WKST=SU",
    );
  });

  it("stays the fourth weekday when the new day is the last of its month", () => {
    expect(repeatOnDay("FREQ=MONTHLY;BYDAY=4TU;COUNT=4;WKST=SU", "2027-03-23", "2027-02-24")).toBe(
      "FREQ=MONTHLY;COUNT=4;BYDAY=4WE;WKST=SU",
    );
  });

  it("becomes the last weekday on a fifth one, which no rule can count", () => {
    expect(repeatOnDay("FREQ=MONTHLY;BYDAY=4TU", "2027-03-23", "2027-03-30")).toBe("FREQ=MONTHLY;BYDAY=-1TU");
  });

  it("keeps a last weekday as the last weekday", () => {
    expect(repeatOnDay("FREQ=MONTHLY;BYDAY=-1TU", "2027-02-23", "2027-02-24")).toBe(
      "FREQ=MONTHLY;BYDAY=-1WE",
    );
  });
});
