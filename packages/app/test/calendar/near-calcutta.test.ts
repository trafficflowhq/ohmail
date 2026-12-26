import { describe, expect, it } from "vitest";

import { placeRegion } from "../../src/calendar/place-region.js";

describe("placeRegion with the Calcutta alias", () => {
  it("places an Asia/Calcutta appointment in India, not the device city", () => {
    expect(placeRegion("Asia/Calcutta", "Europe/Berlin")).toEqual({
      home: "IN",
      near: { lat: 22.6, lon: 88.4 },
    });
  });

  it("places a null zone with an Asia/Calcutta device in India", () => {
    expect(placeRegion(null, "Asia/Calcutta")).toEqual({
      home: "IN",
      near: { lat: 22.6, lon: 88.4 },
    });
  });

  it("still places a Berlin appointment with a Calcutta device in Germany", () => {
    expect(placeRegion("Europe/Berlin", "Asia/Calcutta")).toEqual({
      home: "DE",
      near: { lat: 52.5, lon: 13.4 },
    });
  });
});
