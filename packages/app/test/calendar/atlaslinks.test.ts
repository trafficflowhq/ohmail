import { describe, expect, it } from "vitest";
import { placeRegion } from "../../src/calendar/place-region.js";

describe("older zone names resolve to their city", () => {
  it("resolves US/Eastern and US/Pacific and Canada/Eastern from a Zurich device", () => {
    expect(placeRegion("US/Eastern", "Europe/Zurich")).toEqual({
      home: "US",
      near: { lat: 40.7, lon: -74 },
    });
    expect(placeRegion("US/Pacific", "Europe/Zurich")).toEqual({
      home: "US",
      near: { lat: 34.1, lon: -118.2 },
    });
    expect(placeRegion("Canada/Eastern", "Europe/Zurich")).toEqual({
      home: "CA",
      near: { lat: 43.7, lon: -79.4 },
    });
  });

  it("still answers the old spelling of the Indian city", () => {
    expect(placeRegion("Asia/Calcutta", "Europe/Zurich")).toEqual({
      home: "IN",
      near: { lat: 22.6, lon: 88.4 },
    });
  });
});
