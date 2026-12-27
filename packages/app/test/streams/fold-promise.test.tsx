/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { QuickCapture } from "../../src/place-list/quick-return.js";
import { useFilterPosition } from "../../src/stream/filter-position.js";

const flags = vi.hoisted(() => ({ filtering: false, paints: [] as Array<() => void> }));

vi.mock("@ohmail/app-logic/lists/quick-find", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/lists/quick-find")>();
  return { ...actual, useFiltering: () => flags.filtering };
});

vi.mock("@ohmail/app-logic/lists/visit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/lists/visit")>();
  return {
    ...actual,
    afterPaint: (_el: HTMLElement | null, cb: () => void) => {
      flags.paints.push(cb);
      return () => {};
    },
  };
});

type Params = Parameters<typeof useFilterPosition>;

afterEach(() => {
  cleanup();
  flags.filtering = false;
  flags.paints.length = 0;
});

function world() {
  const scroller = document.createElement("div");
  document.body.append(scroller);
  const capture = { current: null as (() => void) | null };
  const model = { place: "news", scroller, read: { own: (fn: () => void) => fn() } } as unknown as Params[0];
  const viewport = { ids: ["a"], start: 0, end: 1, armed: true, ensure: vi.fn() } as unknown as Params[1];
  const flight = { id: "a", entry: null, mayExpand: true, priorToolbar: null, settled: true };
  const landed = { current: flight } as unknown as Params[3];
  const link = { current: "a" as string | null };
  const setLinked = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QuickCapture.Provider value={capture}>{children}</QuickCapture.Provider>
  );
  const view = renderHook(() => useFilterPosition(model, viewport, "a", landed, link.current, setLinked), {
    wrapper,
  });
  return { capture, view, setLinked, flight, landed, link };
}

function draw(w: ReturnType<typeof world>, folded: boolean) {
  w.capture.current!();
  flags.filtering = true;
  w.view.rerender();
  if (folded) {
    // What a fold does: the live landing refuses to expand and the link drops.
    w.flight.mayExpand = false;
    w.link.current = null;
    w.view.rerender();
  }
  w.setLinked.mockClear();
  flags.filtering = false;
  w.view.rerender();
}

it("clearing Find keeps a card the reader folded shut shut", () => {
  const w = world();
  draw(w, true);
  expect(w.setLinked).toHaveBeenLastCalledWith(null);
  expect(w.landed.current).toBe(w.flight);
});

it("clearing Find leaves an untouched card linked", () => {
  const w = world();
  draw(w, false);
  expect(w.setLinked).toHaveBeenLastCalledWith("a");
  expect(w.landed.current).toBe(w.flight);
});
