import { describe, expect, it } from "vitest";
import { placeSecondLine } from "../../src/calendar/place-region.js";

describe("a foreign place stays usable without country names", () => {
  it("shows the country code when the runtime lacks the display formatter", () => {
    const saved = Object.getOwnPropertyDescriptor(Intl, "DisplayNames");
    try {
      Object.defineProperty(Intl, "DisplayNames", { value: undefined });
      expect(placeSecondLine("Lyon", "FR", "CH", "en")).toBe("Lyon, FR");
      expect(placeSecondLine("", "FR", "CH", "en")).toBe("FR");
    } finally {
      if (saved !== undefined) Object.defineProperty(Intl, "DisplayNames", saved);
    }
  });

  it("shows the full country name when the formatter is there", () => {
    expect(placeSecondLine("Lyon", "FR", "CH", "en")).toBe("Lyon, France");
  });
});
