/**
 * German city names with a region and decomposed accents still resolve: the
 * menu hands over lowercased qualified terms typed with combining marks.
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

const list = ["Europe/Vienna", "Europe/Brussels", "Europe/Kyiv"];

describe("German cities with a region find their zone", () => {
  it("region-qualified German names resolve to their zone", async () => {
    const { zoneForCity } = await loadWithListed(list);
    expect(zoneForCity("europe/wien")).toBe("Europe/Vienna");
    expect(zoneForCity("europe/kiew")).toBe("Europe/Kyiv");
  });

  it("a decomposed accent resolves, and a wrong region stays without a zone", async () => {
    const { zoneForCity } = await loadWithListed(list);
    expect(zoneForCity("bru\u0308ssel")).toBe("Europe/Brussels");
    expect(zoneForCity("asia/wien")).toBeUndefined();
  });
});
