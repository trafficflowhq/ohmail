/** When the wall clock moves back an hour, a kept answer must not live on: only the monotonic clock decides the window. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { suggestionStore } from "../../src/base/Overlays/use-suggestions.js";

describe("the store's window under a wall clock that moves back", () => {
  afterEach(() => vi.restoreAllMocks());

  const groups = [{ rows: [{ id: "1", primary: "Old Hall" }] }];

  it("a wall hour back with the monotonic window past keeps no answer", () => {
    const wall = vi.spyOn(Date, "now").mockReturnValue(1000000);
    const mono = vi.spyOn(performance, "now").mockReturnValue(100);
    const store = suggestionStore();
    store.set("Oak", groups);
    wall.mockReturnValue(1000000 - 3600000);
    mono.mockReturnValue(300101);
    expect(store.get("Oak")).toBeUndefined();
  });

  it("the same wall and a monotonic moment one before the edge still answer with the kept groups", () => {
    vi.spyOn(Date, "now").mockReturnValue(1000000);
    const mono = vi.spyOn(performance, "now").mockReturnValue(100);
    const store = suggestionStore();
    store.set("Oak", groups);
    mono.mockReturnValue(300100);
    expect(store.get("Oak")).toBe(groups);
  });
});
