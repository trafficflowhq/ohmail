import { describe, expect, it } from "vitest";
import { messageStamp, shownDateOf } from "@ohmail/client-engine";
import { letterStampInstant } from "../../src/reader/head-model.js";

/** The list and the open letter must date a copy by the SAME arrival instant. */
const NOW = new Date("2026-06-02T11:00:00Z");
const ARRIVAL = "2026-06-02T10:00:00Z";

describe("one arrival in the list and the open letter", () => {
  it("dates an undated copy by the recorded arrival, not a blank", () => {
    const row = { date: null, sortAt: undefined, arrivedAt: ARRIVAL };
    expect(letterStampInstant(row)).toBe(ARRIVAL);
    expect(shownDateOf(row)).toBe(ARRIVAL);
    expect(messageStamp(row, NOW, "UTC")).toBe("10:00");
  });

  it("keeps a future header off both stamps, using the arrival", () => {
    const row = { date: "2030-06-02T12:00:00Z", sortAt: undefined, arrivedAt: ARRIVAL };
    expect(letterStampInstant(row)).toBe(ARRIVAL);
    expect(shownDateOf(row)).toBe(ARRIVAL);
    expect(messageStamp(row, NOW, "UTC")).toBe("10:00");
  });

  it("prefers the sort instant over the arrival when it is readable", () => {
    const sorted = "2026-06-02T09:00:00Z";
    const row = { date: null, sortAt: sorted, arrivedAt: ARRIVAL };
    expect(letterStampInstant(row)).toBe(sorted);
    expect(shownDateOf(row)).toBe(sorted);
    expect(messageStamp(row, NOW, "UTC")).toBe("09:00");
  });
});
