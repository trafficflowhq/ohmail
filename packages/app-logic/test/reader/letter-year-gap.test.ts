import { describe, expect, it } from "vitest";
import { headStamp } from "../../src/reader/head-model.js";

const now = new Date("2026-01-01T00:00:00Z");
const words = { yesterday: (time: string) => time };

describe("the head's stamp keeps the year its full form shows", () => {
  it("keeps a short year in the heading where the full form prints it", () => {
    expect(headStamp("0999-05-03T11:20:00Z", now, "UTC", "en", words).when).toBe("Fri 3 May 999 11:20");
    expect(headStamp("0999-05-03T11:20:00Z", now, "UTC", "de", words).when).toBe("Fr 3 Mai 999 11:20");
  });

  it("keeps an extended ISO year in the heading", () => {
    expect(headStamp("+010000-05-03T11:20:00Z", now, "UTC", "en", words).when).toBe("Wed 3 May 10000 11:20");
  });

  it("still shows the year of an ordinary past year", () => {
    expect(headStamp("2025-05-03T11:20:00Z", now, "UTC", "en", words).when).toBe("Sat 3 May 2025 11:20");
  });
});
