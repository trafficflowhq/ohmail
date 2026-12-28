/** After a night of sleep the wall clock has jumped a day but the monotonic clock only a little; a kept answer must not survive. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { suggestionStore } from "../../src/base/Overlays/use-suggestions.js";

describe("the store's window after the phone slept overnight", () => {
  afterEach(() => vi.restoreAllMocks());

  const groups = [{ rows: [{ id: "1", primary: "Old Hall" }] }];

  it("a day on the wall with only a little monotonic past keeps no answer", () => {
    vi.spyOn(Date, "now").mockReturnValue(1000000);
    vi.spyOn(performance, "now").mockReturnValue(100);
    const store = suggestionStore();
    store.set("Oak", groups);
    vi.mocked(Date.now).mockReturnValue(1000000 + 86400000);
    vi.mocked(performance.now).mockReturnValue(175);
    expect(store.get("Oak")).toBeUndefined();
  });

  it("both clocks moved exactly to the limit still answer with the kept groups", () => {
    vi.spyOn(Date, "now").mockReturnValue(1000000);
    vi.spyOn(performance, "now").mockReturnValue(100);
    const store = suggestionStore();
    store.set("Oak", groups);
    vi.mocked(Date.now).mockReturnValue(1000000 + 300000);
    vi.mocked(performance.now).mockReturnValue(300100);
    expect(store.get("Oak")).toBe(groups);
  });
});
