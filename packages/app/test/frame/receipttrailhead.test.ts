/** @vitest-environment jsdom */
/**
 * A kept reader belongs to the search it was opened under: a letter open under one term does not follow a request
 * for older pottery receipts, which asks for a different folder, term and date. The same search words still
 * restore it.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useKeptReader } from "../../src/frame/route-memory.js";
import { fragmentOf, routeOf } from "../../src/frame/route.js";
import type { AnyPlaceId, FramePlaces, PlaceEntry } from "../../src/frame/contract.js";
import { NO_PLACES } from "../support/fake-host.js";

const pane = () => null;
const place = (id: AnyPlaceId, keeps: boolean): PlaceEntry => ({
  id,
  body: id,
  rail: null,
  panes: keeps
    ? { kind: "columns", List: pane, Reading: pane, keepsOpen: true }
    : { kind: "columns", List: pane, Reading: pane },
});
const PLACES: FramePlaces = {
  ...NO_PLACES,
  search: place("search", true),
  receipts: place("receipts", false),
};

afterEach(cleanup);

describe("a kept reader stays under the search it was opened from", () => {
  it("does not follow a search for older pottery receipts into the search that showed the letter", () => {
    const hook = renderHook(({ at }) => useKeptReader(at, PLACES), {
      initialProps: { at: routeOf("#/search/m/letterA?q=meeting") },
    });
    hook.rerender({ at: routeOf("#/receipts") });
    const older = routeOf("#/search?folder=ohmail%2FReceipts&q=pottery&before=2026-12-25T00%3A00%3A00.000Z");
    const kept = hook.result.current(older);
    // The frame's spread, done only where the lookup gives a reader, as in Frame's go.
    const fragment = fragmentOf(kept === undefined ? older : { ...older, ...kept });
    expect(kept).toBeUndefined();
    expect(fragment).not.toContain("/m/letterA");
  });

  it("still restores the letter for the very same search words", () => {
    const hook = renderHook(({ at }) => useKeptReader(at, PLACES), {
      initialProps: { at: routeOf("#/search/m/letterA?q=meeting") },
    });
    const kept = hook.result.current(routeOf("#/search?q=meeting"));
    expect(kept?.open).toBe("letterA");
  });
});
