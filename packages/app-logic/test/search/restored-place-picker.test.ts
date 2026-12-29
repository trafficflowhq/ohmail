/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSearchPlaceInventory } from "../../src/search/place-inventory.js";

type InventoryEngine = Parameters<typeof useSearchPlaceInventory>[0];

// The device mirror holds one letter in Today; the archive would answer with a second folder.
const engineFor = (searchPlaces: ReturnType<typeof vi.fn>): InventoryEngine =>
  ({
    read: () => ({ stampOf: () => 1, list: () => [{ folder: "Today" }] }),
    searchPlaces,
  }) as unknown as InventoryEngine;

describe("a restored tab asks the archive again on pageshow", () => {
  let online: boolean;

  beforeEach(() => {
    online = false;
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("recovers the archive on a persisted pageshow with no online event", async () => {
    const searchPlaces = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue([{ folder: "Archive", count: 42 }]);
    const engine = engineFor(searchPlaces);
    const { result, unmount } = renderHook(() => useSearchPlaceInventory(engine, "acct"));
    await act(async () => {});
    expect(result.current.map((row) => row.count)).toEqual([1]);

    online = true;
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect(searchPlaces).toHaveBeenCalledTimes(2);
    expect(result.current.map((row) => row.count)).toEqual([42]);
    unmount();
  });

  it("keeps the read count while offline and after the answer", async () => {
    const searchPlaces = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue([{ folder: "Archive", count: 42 }]);
    const engine = engineFor(searchPlaces);
    const { result, unmount } = renderHook(() => useSearchPlaceInventory(engine, "acct"));
    await act(async () => {});
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect(searchPlaces).toHaveBeenCalledTimes(1);

    online = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(result.current.map((row) => row.count)).toEqual([42]);
    expect(searchPlaces).toHaveBeenCalledTimes(2);

    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect(searchPlaces).toHaveBeenCalledTimes(2);
    unmount();
  });
});
