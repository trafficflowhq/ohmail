import { describe, expect, it } from "vitest";
import { weekTitle } from "../../../src/calendar/spans/format.js";

const proto: object = Intl.DateTimeFormat.prototype;
const original = Object.getOwnPropertyDescriptor(proto, "formatRange");

/* Some date formatters carry no range formatting at all; hide it and bring it back untouched. */
function withoutRange<T>(body: () => T): T {
  Object.defineProperty(proto, "formatRange", { value: undefined, writable: true, configurable: true });
  try {
    return body();
  } finally {
    if (original) Object.defineProperty(proto, "formatRange", original);
    else Reflect.deleteProperty(proto, "formatRange");
  }
}

describe("a week title where the formatter cannot say a range", () => {
  it("writes each end itself in English across a month end", () => {
    withoutRange(() => {
      expect(weekTitle("2026-09-28", "2026-10-04", "en", "2026")).toBe("28 Sep – 4 Oct");
    });
  });
  it("writes each end itself in German across a year end", () => {
    withoutRange(() => {
      expect(weekTitle("2026-12-28", "2027-01-03", "de", "2026")).toBe("28. Dez. 2026 – 3. Jan. 2027");
    });
  });
  it("names one day once when a week is a single day", () => {
    withoutRange(() => {
      expect(weekTitle("2026-11-04", "2026-11-04", "en", "2026")).toBe(
        new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }).format(
          new Date(Date.UTC(2026, 10, 4, 12)),
        ),
      );
    });
  });
});

describe("a week title where the formatter can say a range", () => {
  it("keeps the compact native range with the same dash spacing", () => {
    const noon = (d: number) => new Date(Date.UTC(2026, 10, d, 12));
    const said = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" })
      .formatRange(noon(2), noon(8))
      ?.replace(/\s*–\s*/g, " – ");
    expect(weekTitle("2026-11-02", "2026-11-08", "en", "2026")).toBe(said);
  });
});
