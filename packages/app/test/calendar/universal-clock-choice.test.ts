/**
 * The clock settings lists must offer UTC: some platforms leave it out of their zone names, yet people pick it.
 * The list keeps the platform names in their order and appends UTC once, when it is missing.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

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

describe("the zone names offer UTC", () => {
  it("when the platform list lacks UTC, the two names stand in order and UTC follows once", async () => {
    const { knownZones, zoneForCity } = await loadWithListed(["Europe/Zurich", "Asia/Tokyo"]);
    expect(knownZones()).toEqual(["Europe/Zurich", "Asia/Tokyo", "UTC"]);
    expect(knownZones()).toBe(knownZones());
    expect(knownZones()).toContain(zoneForCity("gmt"));
  });

  it("when UTC stands among the names, it keeps its place and never repeats", async () => {
    const { knownZones } = await loadWithListed(["UTC", "Europe/Zurich"]);
    expect(knownZones()).toEqual(["UTC", "Europe/Zurich"]);
  });

  it("when the platform names nothing, UTC alone remains", async () => {
    const { knownZones } = await loadWithListed([]);
    expect(knownZones()).toEqual(["UTC"]);
  });
});
