/**
 * Cities spelled two ways must find the same zone: the zone list carries one
 * spelling, people search with the other, and both forms are in common use.
 * The reader mock keeps the host's own time zone names out of the result.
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

describe("city names find their zone", () => {
  it("when the list holds the older spellings, the newer forms resolve to them", async () => {
    const { zoneForCity } = await loadWithListed(["Europe/Kiev", "Asia/Katmandu", "Asia/Tokyo"]);
    expect(zoneForCity("KYIV")).toBe("Europe/Kiev");
    expect(zoneForCity("Kathmandu")).toBe("Asia/Katmandu");
    expect(zoneForCity("Tokyo")).toBe("Asia/Tokyo");
  });

  it("when the list holds the newer spellings, the older forms resolve to them", async () => {
    const { zoneForCity } = await loadWithListed(["Europe/Kyiv", "Asia/Kathmandu"]);
    expect(zoneForCity("Kiev")).toBe("Europe/Kyiv");
    expect(zoneForCity("Katmandu")).toBe("Asia/Kathmandu");
  });
});
