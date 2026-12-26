import { expect, it } from "vitest";
import { standingDayWord } from "../../src/text/format.js";

/** The reader's calendar decides: late on the 10th in UTC is already the 11th in Zurich. */
it("names today and yesterday by the reader's midnight, a day of this year short, an older one whole", () => {
  const now = new Date(Date.UTC(2026, 10, 11, 9));
  const said = (at: number, locale: "en" | "de" = "en") =>
    standingDayWord(new Date(at).toISOString(), now, locale, "Europe/Zurich");
  expect(said(Date.UTC(2026, 10, 10, 23, 30))).toBe("today");
  expect(said(Date.UTC(2026, 10, 10, 9))).toBe("yesterday");
  expect(said(Date.UTC(2026, 10, 10, 9), "de")).toBe("gestern");
  expect(said(Date.UTC(2026, 10, 3, 9))).toBe("3 Nov");
  expect(said(Date.UTC(2026, 10, 3, 9), "de")).toBe("3. Nov.");
  expect(said(Date.UTC(2025, 10, 3, 9))).toBe("3 Nov 2025");
  // A device whose clock runs behind the server's says a day, never "in 1 day".
  expect(said(Date.UTC(2026, 10, 12, 9))).toBe("12 Nov");
  expect(standingDayWord("", now, "en", "Europe/Zurich")).toBe("—");
});
