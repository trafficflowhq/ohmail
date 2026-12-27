import { describe, expect, it } from "vitest";
import { placeRegion } from "../../src/calendar/place-region.js";

const device = "Europe/Zurich";

describe("alias zone names fold onto their city", () => {
  it.each([
    ["US/Central", { home: "US", near: { lat: 41.9, lon: -87.6 } }],
    ["Canada/Pacific", { home: "CA", near: { lat: 49.3, lon: -123.1 } }],
    ["Japan", { home: "JP", near: { lat: 35.7, lon: 139.7 } }],
  ])("resolves %s to the same place as its IANA name from a Zurich device", (zone, expected) => {
    expect(placeRegion(zone, device)).toEqual(expected);
  });

  it("keeps answering Switzerland for a zone no platform knows", () => {
    expect(placeRegion("Mars/Olympus", device)).toEqual({
      home: "CH",
      near: { lat: 47.4, lon: 8.5 },
    });
  });
});
