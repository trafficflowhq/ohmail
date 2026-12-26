import { describe, expect, it, vi } from "vitest";
/* Aliased so the lint rule does not read this plain double call as a hook in a component. */
import { usePickedSenders as pickSenders } from "../../src/screener/list/picked-senders.js";

const doubles = vi.hoisted(() => {
  const keptVerbs = vi.fn(() => [] as unknown[]);
  const selection = {
    ids: [] as readonly string[],
    active: true,
    clear: () => undefined,
  };
  return { keptVerbs, selection };
});

vi.mock("../../src/place-list/use-row-selection.js", () => ({
  useRowSelection: () => doubles.selection,
}));

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
}));

vi.mock("@ohmail/app-logic/keys", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/keys")>();
  return { ...actual, useOptionalKeyBindings: vi.fn() };
});

vi.mock("../../src/screener/sender/Kept.js", () => ({
  keptVerbs: doubles.keptVerbs,
}));

type Args = Parameters<typeof pickSenders>[0];

function callWith(segment: "screened" | "spam", rows: readonly unknown[], ids: readonly string[]): unknown {
  doubles.selection.ids = ids;
  doubles.keptVerbs.mockClear();
  pickSenders({
    view: { rows, openId: null, full: true, decidePicked: undefined },
    all: { isExiting: () => false },
    segment,
    phone: true,
    keysHere: false,
    words: {},
  } as unknown as Args);
  return doubles.keptVerbs.mock.calls[0]?.[2];
}

describe("a ticked range in screened out", () => {
  it("filters through one set of the ticked ids, not a scan of the array per row", () => {
    const a = { id: "a" };
    const b = { id: "b" };
    const c = { id: "c" };
    const ids = ["c", "a"];
    const includes = vi.spyOn(ids, "includes");
    const kept = callWith("screened", [a, b, c], ids);
    expect(kept).toEqual([a, c]);
    expect(includes).toHaveBeenCalledTimes(0);
  });

  it("keeps the pinned spam wrappers themselves, in the list's order", () => {
    const a = { id: "a" };
    const b = { id: "b" };
    const c = { id: "c" };
    const wrapA = { pinned: true, sender: a };
    const wrapB = { pinned: true, sender: b };
    const wrapC = { pinned: true, sender: c };
    const kept = callWith("screened", [wrapA, wrapB, wrapC], ["c", "a"]) as unknown[];
    expect(kept).toHaveLength(2);
    expect(kept[0]).toBe(wrapA);
    expect(kept[1]).toBe(wrapC);
  });
});
