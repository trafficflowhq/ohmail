/**
 * A zone pasted from the address bar keeps its underscores; the listed zone
 * names the city with a space, so the search must use the same spacing.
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

describe("pasted zone names find their clock", () => {
  it("full zone names with underscores resolve to the listed zone", async () => {
    const { zoneForCity } = await loadWithListed(["America/New_York", "America/Los_Angeles"]);
    expect(zoneForCity("America/New_York")).toBe("America/New_York");
    expect(zoneForCity("Los_Angeles")).toBe("America/Los_Angeles");
  });

  it("a region that names no such city stays undefined", async () => {
    const { zoneForCity } = await loadWithListed(["America/New_York", "America/Los_Angeles"]);
    expect(zoneForCity("Asia/New_York")).toBeUndefined();
  });
});
