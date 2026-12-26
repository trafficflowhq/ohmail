/**
 * Kolkata and Yangon are in everyday use while the zone list carries the older
 * spellings Calcutta and Rangoon; both forms must find the same zone. The
 * reader mock keeps the host's own time zone names out of the result.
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

describe("bengal and bay cities find their zone", () => {
  it("when the list holds the older spellings, the newer forms resolve to them", async () => {
    const { zoneForCity } = await loadWithListed(["Asia/Calcutta", "Asia/Rangoon", "Europe/Kiev"]);
    expect(zoneForCity("Kolkata")).toBe("Asia/Calcutta");
    expect(zoneForCity("YANGON")).toBe("Asia/Rangoon");
  });

  it("keeps Kyiv finding the Kiev zone", async () => {
    const { zoneForCity } = await loadWithListed(["Asia/Calcutta", "Asia/Rangoon", "Europe/Kiev"]);
    expect(zoneForCity("Kyiv")).toBe("Europe/Kiev");
  });
});
