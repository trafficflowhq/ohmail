import { describe, expect, it } from "vitest";
import { placeRegion } from "../../src/calendar/place-region.js";

describe("venue atlas names from a calendar file", () => {
  it("resolves a Windows name and vendor-prefixed or lower-case names", () => {
    expect(placeRegion("Eastern Standard Time", "Europe/Zurich")).toEqual({
      home: "US",
      near: { lat: 40.7, lon: -74 },
    });
    expect(placeRegion("/mozilla.org/20050126_1/Europe/Berlin", "Europe/Zurich")).toEqual({
      home: "DE",
      near: { lat: 52.5, lon: 13.4 },
    });
    expect(placeRegion("europe/berlin", "Europe/Zurich")).toEqual({
      home: "DE",
      near: { lat: 52.5, lon: 13.4 },
    });
  });

  it("keeps the fall-through and answers the old spelling of a city", () => {
    expect(placeRegion("constructor", "Asia/Calcutta")).toEqual({
      home: "IN",
      near: { lat: 22.6, lon: 88.4 },
    });
    expect(placeRegion("Asia/Calcutta", "Europe/Zurich")).toEqual({
      home: "IN",
      near: { lat: 22.6, lon: 88.4 },
    });
  });
});
