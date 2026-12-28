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
  const own = vi.fn((fn: () => void) => fn());
  const ensure = vi.fn(),
    setLinked = vi.fn();
  const model = { place: "news", scroller, read: { own, hands: () => 0 } } as unknown as Params[0];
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
  return { scroller, capture, view, own, ensure, setLinked, landed };
}

it("an abandoned replay never writes over a newer landing on the way back", () => {
  const w = world();
  w.scroller.scrollTop = 320;
  w.capture.current!();
  flags.filtering = true;
  w.view.rerender({ route: "a", start: 0 });
  w.scroller.scrollTop = 0;
  flags.filtering = false;
  w.view.rerender({ route: "a", start: 1 });
  expect(w.ensure).toHaveBeenCalledWith(0);
  w.view.rerender({ route: "b", start: 1 });
  w.scroller.scrollTop = 750;
  w.own.mockClear();
  w.setLinked.mockClear();
  w.landed.current = null;
  w.view.rerender({ route: "a", start: 0 });
  expect(w.scroller.scrollTop).toBe(750);
  expect(w.own).not.toHaveBeenCalled();
  expect(w.setLinked).not.toHaveBeenCalled();
  expect(w.landed.current).toBeNull();
});

it("a saved route reached after a short detour still gets its offset back", () => {
  const w = world();
  w.scroller.scrollTop = 320;
  w.capture.current!();
  flags.filtering = true;
  w.view.rerender({ route: "a", start: 0 });
  w.view.rerender({ route: "b", start: 0 });
  flags.filtering = false;
  w.view.rerender({ route: "b", start: 0 });
  w.view.rerender({ route: "a", start: 0 });
  expect(w.scroller.scrollTop).toBe(320);
});
