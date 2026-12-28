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

describe("archive folders come back to the place picker when the network returns", () => {
  let online: boolean;

  beforeEach(() => {
    online = true;
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("asks the archive again on the online event after a failed first answer", async () => {
    let calls = 0;
    const searchPlaces = vi.fn(() => {
      calls += 1;
      return Promise.resolve(calls === 1 ? null : [{ folder: "Archive", count: 42 }]);
    });
    const engine = engineFor(searchPlaces);
    const { result, unmount } = renderHook(() => useSearchPlaceInventory(engine, "acct"));
    await act(async () => {});
    expect(result.current.map((row) => row.count)).toEqual([1]);

    online = false;
    await act(async () => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(searchPlaces).toHaveBeenCalledTimes(1);

    online = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(searchPlaces).toHaveBeenCalledTimes(2);
    expect(result.current.map((row) => row.count)).toEqual([42]);
    unmount();
  });

  it("keeps the answered archive and asks nothing more after later reconnects", async () => {
    const searchPlaces = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue([{ folder: "Archive", count: 42 }]);
    const engine = engineFor(searchPlaces);
    const { result, unmount } = renderHook(() => useSearchPlaceInventory(engine, "acct"));
    await act(async () => {});
    online = false;
    await act(async () => {
      window.dispatchEvent(new Event("offline"));
    });
    online = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(result.current.map((row) => row.count)).toEqual([42]);
    expect(searchPlaces).toHaveBeenCalledTimes(2);

    online = false;
    await act(async () => {
      window.dispatchEvent(new Event("offline"));
    });
    online = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(searchPlaces).toHaveBeenCalledTimes(2);
    expect(result.current.map((row) => row.count)).toEqual([42]);
    unmount();
  });
});
