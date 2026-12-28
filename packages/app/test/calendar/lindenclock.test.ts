/**
 * A German keyboard without umlaut keys writes Bruessel and Zuerich; both must
 * find their zone just like the accented German name does.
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

const listed = ["Europe/Brussels", "Europe/Zurich"];

describe("the umlaut-free German spelling finds its zone", () => {
  it("the umlaut-free substitute spelling resolves to its zone", async () => {
    const { zoneForCity } = await loadWithListed(listed);
    expect(zoneForCity("Bruessel")).toBe("Europe/Brussels");
  });

  it("an uppercase umlaut-free spelling resolves to its zone", async () => {
    const { zoneForCity } = await loadWithListed(listed);
    expect(zoneForCity("Europe/ZUERICH")).toBe("Europe/Zurich");
  });

  it("a wrong region for the substitute spelling stays without a zone", async () => {
    const { zoneForCity } = await loadWithListed(listed);
    expect(zoneForCity("Asia/Zuerich")).toBeUndefined();
  });

  it("the accented German name still resolves", async () => {
    const { zoneForCity } = await loadWithListed(listed);
    expect(zoneForCity("Brüssel")).toBe("Europe/Brussels");
  });
});
