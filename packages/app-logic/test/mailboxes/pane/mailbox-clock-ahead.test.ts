import { describe, expect, it } from "vitest";
import { stampsOf } from "../../../src/mailboxes/pane/stamps.js";

/**
 * When the device clock is behind, a mailbox addition the server recorded is in the device's future: counting
 * the age clamps it to zero and the row claims "just now" for hours. Say the recorded time instead.
 */
describe("stampsOf ago, with the device clock behind", () => {
  const noon = Date.parse("2026-12-25T12:00Z");

  it("shows the recorded time instead of an age, in both languages", () => {
    const en = stampsOf("en", "UTC", "just now");
    expect(en.ago("2026-12-25T14:00:00Z", noon)).toEqual({
      rel: "25 Dec 2026, 14:00",
      abs: "25 Dec 2026, 14:00",
    });
    const de = stampsOf("de", "UTC", "gerade eben");
    expect(de.ago("2026-12-25T14:00:00Z", noon)).toEqual({
      rel: "25.12.2026, 14:00",
      abs: "25.12.2026, 14:00",
    });
  });

  it("keeps the small clock difference as an age too young for a unit", () => {
    const en = stampsOf("en", "UTC", "just now");
    expect(en.ago("2026-12-25T12:00:44Z", noon).rel).toBe("just now");
    const de = stampsOf("de", "UTC", "gerade eben");
    expect(de.ago("2026-12-25T12:00:44Z", noon).rel).toBe("gerade eben");
  });

  it("leaves invalid input, past ages, day and when as they were", () => {
    const stamps = stampsOf("en", "UTC", "just now");
    expect(stamps.ago("not a time", noon)).toEqual({ rel: "not a time", abs: "not a time" });
    expect(stamps.ago("2026-12-25T10:00:00Z", noon).rel).toBe("2 hours ago");
    expect(stamps.day("not a time")).toBe("—");
    expect(stamps.when("2026-12-25T14:00:00Z", noon)).not.toBe("");
  });
});
