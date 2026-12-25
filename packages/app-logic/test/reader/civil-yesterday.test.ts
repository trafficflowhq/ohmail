import { describe, expect, it } from "vitest";
import { headStamp } from "../../src/reader/head-model.js";

const words = { yesterday: (time: string) => `yesterday ${time}` };

describe("yesterday across a clock change", () => {
  it("in spring the early Monday hours name Sunday as yesterday and Saturday as a dated day", () => {
    // 2026-03-29T22:30Z is Monday 00:30 in Zurich, after the clocks moved forward.
    const now = new Date("2026-03-29T22:30:00.000Z");
    const sunday = headStamp("2026-03-29T10:00:00.000Z", now, "Europe/Zurich", "en", words);
    expect(sunday.when).toBe("yesterday 12:00");
    expect(sunday.short).toBe("yesterday 12:00");
    const saturday = headStamp("2026-03-28T11:00:00.000Z", now, "Europe/Zurich", "en", words);
    expect(saturday.when).toBe("Sat 28 Mar 12:00");
    expect(saturday.short).toBe("28 Mar");
  });

  it("in autumn the night the clocks move back still names the day before as yesterday", () => {
    // 2026-10-25T22:30Z is Sunday 23:30 in Zurich, after the clocks moved back.
    const now = new Date("2026-10-25T22:30:00.000Z");
    const saturday = headStamp("2026-10-24T10:00:00.000Z", now, "Europe/Zurich", "en", words);
    expect(saturday.when).toBe("yesterday 12:00");
    const noon = headStamp("2026-10-25T11:00:00.000Z", now, "Europe/Zurich", "en", words);
    expect(noon.when).toBe("12:00");
  });
});
