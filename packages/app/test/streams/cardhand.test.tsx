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
  let cardTop = 300;
  let hands = 0;
  const scroller = document.createElement("div");
  const card = document.createElement("div");
  card.dataset.streamItem = "a";
  card.getBoundingClientRect = () =>
    ({ top: cardTop - scroller.scrollTop, bottom: 500 - scroller.scrollTop }) as DOMRect;
  scroller.append(card);
  document.body.append(scroller);
  const capture = { current: null as (() => void) | null };
  const own = vi.fn((fn: () => void) => fn());
  const model = { place: "news", scroller, read: { own, hands: () => hands } } as unknown as Params[0];
  const viewport = { ids: ["a"], start: 0, end: 1, armed: true, ensure: vi.fn() } as unknown as Params[1];
  const landed = { current: null } as unknown as Params[3];
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QuickCapture.Provider value={capture}>{children}</QuickCapture.Provider>
  );
  const view = renderHook(() => useFilterPosition(model, viewport, null, landed, null, () => {}), {
    wrapper,
  });
  return {
    scroller,
    capture,
    view,
    own,
    flush: () => flags.paints.splice(0).forEach((cb) => cb()),
    addHand: () => (hands += 1),
    moveCard: (top: number) => (cardTop = top),
  };
}

function clearFilter(w: ReturnType<typeof world>) {
  w.scroller.scrollTop = 320;
  w.capture.current!();
  flags.filtering = true;
  w.view.rerender();
  w.scroller.scrollTop = 0;
  flags.filtering = false;
  w.view.rerender();
}

it("a hand scroll after clearing keeps its place and the deferred restore stands down", () => {
  const w = world();
  clearFilter(w);
  expect(w.scroller.scrollTop).toBe(320);
  w.addHand();
  w.scroller.scrollTop = 390;
  w.flush();
  expect(w.scroller.scrollTop).toBe(390);
  expect(w.own).toHaveBeenCalledTimes(1);
});

it("an unchanged hand count still lets the deferred restore follow a moved card", () => {
  const w = world();
  clearFilter(w);
  w.moveCard(330);
  w.flush();
  expect(w.scroller.scrollTop).toBe(350);
  expect(w.own).toHaveBeenCalledTimes(2);
});
