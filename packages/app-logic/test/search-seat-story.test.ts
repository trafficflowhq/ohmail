/** @vitest-environment jsdom */
/**
 * The seat story: a resumed hit arrives behind the first page, then the list reshuffles around it and the
 * cursor follows the hit. Drawn from a fixed seed; each draw names its seed and step on failure.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSearchCursor } from "../src/search/cursor.js";

const SEED = 127;

/** LCG from the plan; counts how many draws it has taken so a failure can name the step. */
const drawer = (start: number) => {
  let s = start;
  let step = 0;
  return {
    get step() {
      return step;
    },
    pick(n: number): number {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      step += 1;
      return Math.floor((s / 4294967296) * n);
    },
  };
};

type Props = { asked: string; list: string[]; open: string | null; resume: string | null };

const fern = (list: string[], extra: Partial<Props> = {}): Props => ({
  asked: "fern",
  list,
  open: null,
  resume: "cedar",
  ...extra,
});

function mount(initial: Props) {
  return renderHook(
    (p: Props) => useSearchCursor(p.asked, p.list.length, (i) => p.list[i] ?? null, p.open, p.resume),
    {
      initialProps: initial,
    },
  );
}

const POOL = [
  "birch",
  "elder",
  "hazel",
  "maple",
  "rowan",
  "willow",
  "alder",
  "yew",
  "beech",
  "holly",
  "larch",
];

describe("the search seat through reshuffles", () => {
  it("holds the hit through six rotations, keeps a forced opening until the step", () => {
    const r = mount(fern([]));
    expect(r.result.current.at).toBe(-1);

    act(() => r.rerender(fern(["oak", "ash"])));
    expect(r.result.current.at).toBe(0);

    let list = ["ash", "cedar", "oak"];
    act(() => r.rerender(fern(list)));
    expect(r.result.current.at).toBe(1);

    // Six rotations of the last list, one new name in front each time; the cursor stays on the hit.
    for (const name of ["birch", "elm", "rowan", "hazel", "maple", "aspen"]) {
      list = [name, ...list.slice(1), list[0]!];
      act(() => r.rerender(fern(list)));
      expect(list.indexOf("cedar")).toBe(r.result.current.at);
    }

    // Oak is forced open for one render, then released: it stays selected until a step moves the cursor.
    act(() => r.rerender(fern(list, { open: "oak" })));
    expect(r.result.current.at).toBe(list.indexOf("oak"));
    act(() => r.rerender(fern(list)));
    expect(r.result.current.at).toBe(list.indexOf("oak"));
    act(() => r.result.current.stepTo(0));
    expect(r.result.current.at).toBe(0);
  });

  it("steps to a hit, follows a reversal, restarts on a new question", () => {
    const r = mount(fern([]));
    act(() => r.rerender(fern(["oak", "ash"])));
    expect(r.result.current.at).toBe(0);

    let list = ["ash", "cedar", "oak"];
    act(() => r.rerender(fern(list)));
    expect(r.result.current.at).toBe(1);

    act(() => r.result.current.stepTo(0));
    expect(r.result.current.at).toBe(0);

    // The order flips; the cursor follows the hit it holds.
    list = [...list].reverse();
    act(() => r.rerender(fern(list)));
    expect(r.result.current.at).toBe(list.indexOf("ash"));

    // A new question starts at the top, with no held hit.
    act(() => r.rerender(fern(list, { asked: "lake", resume: null })));
    expect(r.result.current.at).toBe(0);

    list = [...list].reverse();
    act(() => r.rerender(fern(list, { asked: "lake", resume: null })));
    expect(r.result.current.at).toBe(0);

    act(() => r.rerender(fern([], { asked: "lake", resume: null })));
    expect(r.result.current.at).toBe(-1);
  });

  // One stream from seed 127 feeds the 24 cases in order; each draw advances it.
  const stream = drawer(SEED);
  it.each(Array.from({ length: 24 }, (_, c) => c))(
    "holds the hit through a reshuffle from seed 127, case %i",
    (c) => {
      const d = stream;
      const label = (n: number) => `seed ${SEED} step ${n}`;

      const b = 2 + d.pick(3);
      const p = d.pick(b);
      const names = Array.from({ length: b - 1 }, (_, i) => POOL[i]!);
      names.splice(p, 0, "cedar");

      const r = mount(fern([]));
      expect(r.result.current.at, label(d.step)).toBe(-1);

      act(() => r.rerender(fern(names)));
      expect(r.result.current.at, label(d.step)).toBe(p);

      const grown = ["front", ...names];
      act(() => r.rerender(fern(grown)));
      expect(r.result.current.at, label(d.step)).toBe(p + 1);

      const flipped = [...grown].reverse();
      act(() => r.rerender(fern(flipped)));
      expect(r.result.current.at, label(d.step)).toBe(flipped.indexOf("cedar"));

      act(() => r.rerender(fern(flipped, { asked: "lake", resume: null })));
      expect(r.result.current.at, label(d.step)).toBe(0);

      act(() => r.rerender(fern([], { asked: "lake", resume: null })));
      expect(r.result.current.at, label(d.step)).toBe(-1);
    },
  );
});
