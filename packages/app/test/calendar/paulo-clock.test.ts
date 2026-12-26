/**
 * Accented city names must find the same zone as the plain spelling the zone
 * list carries: people search with the accents, the list holds none of them.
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

describe("accented city names find their zone", () => {
  it("São Paulo and Bogotá resolve with their accents", async () => {
    const { zoneForCity } = await loadWithListed(["America/Sao_Paulo", "America/Bogota"]);
    expect(zoneForCity("São Paulo")).toBe("America/Sao_Paulo");
    expect(zoneForCity("Bogotá")).toBe("America/Bogota");
  });

  it("the plain spelling still resolves and a lone first name stays undefined", async () => {
    const { zoneForCity } = await loadWithListed(["America/Sao_Paulo", "America/Bogota"]);
    expect(zoneForCity("Sao Paulo")).toBe("America/Sao_Paulo");
    expect(zoneForCity("Paulo")).toBeUndefined();
  });
});
