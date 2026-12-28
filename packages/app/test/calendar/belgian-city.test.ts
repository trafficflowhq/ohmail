/**
 * The city without the accent resolves: people write Brussel, the zone list
 * and the German name both carry the accent as the folded plain letter.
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

describe("the city without the accent finds its zone", () => {
  it("the plain city name resolves to its zone", async () => {
    const { zoneForCity } = await loadWithListed(["Europe/Brussels"]);
    expect(zoneForCity("Brussel")).toBe("Europe/Brussels");
  });

  it("a region-qualified plain city name resolves to its zone", async () => {
    const { zoneForCity } = await loadWithListed(["Europe/Brussels"]);
    expect(zoneForCity("Europe/Brussel")).toBe("Europe/Brussels");
  });

  it("a wrong region stays without a zone", async () => {
    const { zoneForCity } = await loadWithListed(["Europe/Brussels"]);
    expect(zoneForCity("Asia/Brussel")).toBeUndefined();
  });
});
