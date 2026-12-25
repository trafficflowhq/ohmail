import { describe, expect, it } from "vitest";
import { placeRegion } from "../../src/calendar/place-region.js";

describe("place city fallback", () => {
  it("falls back to the device zone when the zone is an inherited key name", () => {
    expect(placeRegion("constructor", "Europe/Berlin")).toEqual({
      home: "DE",
      near: { lat: 52.5, lon: 13.4 },
    });
    expect(placeRegion("toString", "Europe/Berlin")).toEqual({
      home: "DE",
      near: { lat: 52.5, lon: 13.4 },
    });
  });

  it("gives an empty region without throwing for unknown zone and device", () => {
    expect(() => placeRegion("Mars/Olympus", "__proto__")).not.toThrow();
    expect(placeRegion("Mars/Olympus", "__proto__")).toEqual({});
  });

  it("keeps ordinary precedence: the zone wins over the device", () => {
    expect(placeRegion("Europe/Zurich", "Europe/Berlin")).toEqual({
      home: "CH",
      near: { lat: 47.4, lon: 8.5 },
    });
  });

  it("uses the device zone when the zone is null", () => {
    expect(placeRegion(null, "Europe/Berlin")).toEqual({
      home: "DE",
      near: { lat: 52.5, lon: 13.4 },
    });
  });

  it("gives an empty region when both zone and device are unknown", () => {
    expect(placeRegion("Mars/Olympus", "Mars/Olympus")).toEqual({});
  });
});
