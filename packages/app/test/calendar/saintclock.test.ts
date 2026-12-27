/**
 * Searches with periods and apostrophes still find their zone: the list carries
 * the city name without punctuation, people type it the way it is written.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@ohmail/app-logic/calendar", () => ({
  readerZones: () => ({ offsetAt: () => 0 }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

/** Spy on the platform name list and load a fresh copy of the zone names with it. */
async function loadWithListed(listed: string[]) {
  const original = Intl.supportedValuesOf;
  vi.spyOn(Intl, "supportedValuesOf").mockImplementation((kind: string) =>
    kind === "timeZone" ? [...listed] : Reflect.apply(original, Intl, [kind]),
  );
  vi.resetModules();
  return import("../../src/calendar/zone-names.js");
}

describe("punctuated city names find their zone", () => {
  it("periods and apostrophes are dropped before the lookup", async () => {
    const { zoneForCity } = await loadWithListed(["America/St_Johns", "America/St_Lucia"]);
    expect(zoneForCity("St. John's")).toBe("America/St_Johns");
    expect(zoneForCity("America/St John's")).toBe("America/St_Johns");
    expect(zoneForCity("St. Lucia")).toBe("America/St_Lucia");
    expect(zoneForCity("St. John’s")).toBe("America/St_Johns");
  });

  it("names without punctuation still resolve and a foreign region stays unmatched", async () => {
    const { zoneForCity } = await loadWithListed(["America/St_Johns", "America/St_Lucia"]);
    expect(zoneForCity("St Johns")).toBe("America/St_Johns");
    expect(zoneForCity("Europe/St. Lucia")).toBeUndefined();
  });
});
