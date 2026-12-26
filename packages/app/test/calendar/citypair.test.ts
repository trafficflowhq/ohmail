/**
 * Full names with a region find the zone by its city: the menu hands over
 * lowercased qualified terms, and the platform list carries the sister spelling.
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

describe("qualified city names find their zone", () => {
  it("region-qualified searches resolve through the spelling table", async () => {
    const { zoneForCity } = await loadWithListed(["Europe/Kiev", "Asia/Calcutta"]);
    expect(zoneForCity("europe/kyiv")).toBe("Europe/Kiev");
    expect(zoneForCity("asia/kolkata")).toBe("Asia/Calcutta");
    expect(zoneForCity("asia/kyiv")).toBeUndefined();
  });

  it("when the list holds the newer spelling, the older form resolves too", async () => {
    const { zoneForCity } = await loadWithListed(["Europe/Kyiv"]);
    expect(zoneForCity("europe/kiev")).toBe("Europe/Kyiv");
    expect(zoneForCity("kyiv")).toBe("Europe/Kyiv");
  });
});
