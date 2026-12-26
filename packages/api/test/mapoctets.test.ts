import { describe, expect, it, vi } from "vitest";
import { makePlaceSuggester, readPlaceQuestion } from "../src/calendar/places.js";
import { boxAddress, collection, feature, loopback, placeBox } from "./_place-box.js";

/**
 * A geocoder that starts its answer with the UTF-8 byte order mark: the town must still arrive.
 * Each draw gets a fresh box and a fresh suggester, so nothing is cached or held from before.
 */

const town = collection(feature({ type: "city", name: "Zürich" }, 8, 47));
const asked = [{ kind: "town", first: "Zürich", second: "", country: null, lon: 8, lat: 47 }];

describe("meeting place suggestions with a byte order mark", () => {
  it("an answer that starts with the mark still gives its town", async () => {
    const box = await placeBox();
    try {
      box.answer(() => ({ status: 200, body: "\uFEFF" + JSON.stringify(town) }));
      const suggester = makePlaceSuggester(
        { address: boxAddress(box), token: null },
        { resolver: { resolve: vi.fn(loopback.resolve) }, now: () => 1_000_000 },
      );
      const answer = await suggester.suggest("acct-1", readPlaceQuestion({ text: "zurich" }));
      expect(answer).toEqual({ state: "ok", credit: "osm", places: asked });
      expect(box.asked.length).toBe(1);
    } finally {
      await box.close();
    }
  });

  it("the same question over plain JSON gives the identical object", async () => {
    const box = await placeBox();
    try {
      box.answer(() => ({ status: 200, body: JSON.stringify(town) }));
      const suggester = makePlaceSuggester(
        { address: boxAddress(box), token: null },
        { resolver: { resolve: vi.fn(loopback.resolve) }, now: () => 1_000_000 },
      );
      const answer = await suggester.suggest("acct-1", readPlaceQuestion({ text: "zurich" }));
      expect(answer).toEqual({ state: "ok", credit: "osm", places: asked });
      expect(box.asked.length).toBe(1);
    } finally {
      await box.close();
    }
  });

  it("a body of only an opening brace is down with no places", async () => {
    const box = await placeBox();
    try {
      box.answer(() => ({ status: 200, body: "{" }));
      const suggester = makePlaceSuggester(
        { address: boxAddress(box), token: null },
        { resolver: { resolve: vi.fn(loopback.resolve) }, now: () => 1_000_000 },
      );
      const answer = await suggester.suggest("acct-1", readPlaceQuestion({ text: "zurich" }));
      expect(answer).toEqual({ state: "down", credit: null, places: [] });
      expect(box.asked.length).toBe(1);
    } finally {
      await box.close();
    }
  });
});