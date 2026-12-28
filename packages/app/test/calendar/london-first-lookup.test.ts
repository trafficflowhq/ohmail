/**
 * The first city search must not check every city's clock: while the full list
 * is not open yet, a search asks about only the zone whose name it matched.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const { offsetAt } = vi.hoisted(() => ({
  offsetAt: vi.fn((zone: string) => (zone === "Asia/Tokyo" ? null : 0)),
}));

vi.mock("@ohmail/app-logic/calendar", () => ({
  readerZones: () => ({ offsetAt }),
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

/** The zones the search asked about, in the order it asked. */
function askedZones() {
  return offsetAt.mock.calls.map(([zone]) => zone);
}

describe("the first city search checks only the zone it matched", () => {
  it("asks about the matched city alone, before the list is opened", async () => {
    offsetAt.mockClear();
    const { zoneForCity } = await loadWithListed(["Europe/Zurich", "Europe/London", "Asia/Tokyo"]);
    expect(zoneForCity("London")).toBe("Europe/London");
    expect(askedZones()).toEqual(["Europe/London"]);

    offsetAt.mockClear();
    expect(zoneForCity("Atlantis")).toBeUndefined();
    expect(askedZones()).toEqual([]);

    offsetAt.mockClear();
    expect(zoneForCity("Tokyo")).toBeUndefined();
    expect(askedZones()).toEqual(["Asia/Tokyo"]);
  });

  it("opens the full list on demand and serves the city from the cache", async () => {
    offsetAt.mockClear();
    const { knownZones, zoneForCity } = await loadWithListed([
      "Europe/Zurich",
      "Europe/London",
      "Asia/Tokyo",
    ]);
    expect(knownZones()).toEqual(["Europe/Zurich", "Europe/London", "UTC"]);

    offsetAt.mockClear();
    expect(knownZones()).toBe(knownZones());
    expect(zoneForCity("Zürich")).toBe("Europe/Zurich");
    expect(askedZones()).toEqual([]);
  });
});
