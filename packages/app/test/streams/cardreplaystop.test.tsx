/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { QuickCapture } from "../../src/place-list/quick-return.js";
import { useFilterPosition } from "../../src/stream/filter-position.js";

const flags = vi.hoisted(() => ({ filtering: false, paints: [] as Array<() => void> }));
const scrollers: HTMLElement[] = [];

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
  while (scrollers.length) scrollers.pop()?.remove();
});

function world() {
  const scroller = document.createElement("div");
  const card = document.createElement("div");
  card.dataset.streamItem = "a";
  card.getBoundingClientRect = () =>
    ({ top: 300 - scroller.scrollTop, bottom: 500 - scroller.scrollTop }) as DOMRect;
  scroller.append(card);
  document.body.append(scroller);
  scrollers.push(scroller);
  const capture = { current: null as (() => void) | null };
  let hands = 0;
  const own = vi.fn((fn: () => void) => fn()),
    ensure = vi.fn(),
    setLinked = vi.fn();
  const model = { place: "news", scroller, read: { own, hands: () => hands } } as unknown as Params[0];
  const flight = { id: "a", entry: null, mayExpand: true, priorToolbar: null, settled: true };
  const landed = { current: flight } as unknown as Params[3];
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QuickCapture.Provider value={capture}>{children}</QuickCapture.Provider>
  );
  const view = renderHook(
    ({ route, start }: { route: string | null; start: number }) => {
      const viewport = { ids: ["a", "b"], start, end: 2, armed: true, ensure } as unknown as Params[1];
      return useFilterPosition(model, viewport, route, landed, "a", setLinked);
    },
    { wrapper, initialProps: { route: "a" as string | null, start: 0 } },
  );
  return { scroller, capture, view, own, ensure, setLinked, landed, bump: () => (hands += 1) };
}
function enterAndLeaveFiltering(w: ReturnType<typeof world>) {
  w.scroller.scrollTop = 320;
  w.capture.current!();
  flags.filtering = true;
  w.view.rerender({ route: "a", start: 0 });
  flags.filtering = false;
  w.view.rerender({ route: "a", start: 1 });
  expect(w.ensure).toHaveBeenCalledWith(0);
}

it("a newer landing survives a restore that the hand count has cancelled", () => {
  const w = world();
  enterAndLeaveFiltering(w);
  const fresh = { id: "a", entry: null, mayExpand: false, priorToolbar: null, settled: true };
  w.landed.current = fresh;
  w.setLinked.mockClear();
  w.own.mockClear();
  w.scroller.scrollTop = 390;
  w.bump();
  w.view.rerender({ route: "a", start: 0 });
  expect(w.landed.current).toBe(fresh);
  expect(w.setLinked).not.toHaveBeenCalled();
  expect(w.own).not.toHaveBeenCalled();
  expect(w.scroller.scrollTop).toBe(390);
});

it("without a hand move the replay still reinstates the flight and the link", () => {
  const w = world();
  enterAndLeaveFiltering(w);
  const first = w.landed.current;
  w.view.rerender({ route: "a", start: 0 });
  expect(w.landed.current).toBe(first);
  expect(w.setLinked).toHaveBeenCalledWith("a");
  expect(w.scroller.scrollTop).toBe(320);
});
