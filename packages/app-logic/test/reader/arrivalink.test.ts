/** The stamp keeps the recorded arrival when a copy carries an unreadable sort instant. */
import { expect, it } from "vitest";
import { letterStampInstant } from "../../src/reader/head-model.js";

const ARRIVAL = "2026-01-01T00:00:00Z";

it("uses the arrival when the sort instant cannot be read and the letter is undated", () => {
  expect(letterStampInstant({ date: null, sortAt: "bad", arrivedAt: ARRIVAL })).toBe(ARRIVAL);
});

it("uses the arrival when the sort instant cannot be read and the header lies in the future", () => {
  expect(letterStampInstant({ date: "2030-01-01T00:00:00Z", sortAt: "bad", arrivedAt: ARRIVAL })).toBe(
    ARRIVAL,
  );
});

it("keeps a readable sort instant over a future header", () => {
  expect(
    letterStampInstant({
      date: "2030-01-01T00:00:00Z",
      sortAt: "2027-01-01T00:00:00Z",
      arrivedAt: ARRIVAL,
    }),
  ).toBe("2027-01-01T00:00:00Z");
});
