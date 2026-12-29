/**
 * Devices listing older zone names (Asia/Saigon, America/Godthab) must still
 * find those zones through the newer spellings, and the other way round.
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

describe("renamed cities find their zone", () => {
  it("when the list holds the older names, the newer forms resolve to them", async () => {
    const { zoneForCity } = await loadWithListed(["Asia/Saigon", "America/Godthab"]);
    expect(zoneForCity("Ho Chi Minh")).toBe("Asia/Saigon");
    expect(zoneForCity("Asia/Ho_Chi_Minh")).toBe("Asia/Saigon");
    expect(zoneForCity("Nuuk")).toBe("America/Godthab");
  });

  it("when the list holds the newer names, the older forms resolve to them", async () => {
    const { zoneForCity } = await loadWithListed(["Asia/Ho_Chi_Minh", "America/Nuuk"]);
    expect(zoneForCity("Saigon")).toBe("Asia/Ho_Chi_Minh");
    expect(zoneForCity("Godthab")).toBe("America/Nuuk");
    expect(zoneForCity("America/Saigon")).toBeUndefined();
  });
});
