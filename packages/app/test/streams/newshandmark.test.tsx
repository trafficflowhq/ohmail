/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { StreamVisits, type StreamModel } from "@ohmail/app-logic/streams";
import { useStreamClips } from "../../src/stream/use-stream-column.js";

vi.mock("../../src/stream/filter-position.js", () => ({
  useFilterPosition: () => {},
}));

type Viewport = Parameters<typeof useStreamClips>[3];
type Positions = Map<"news", { top: number; id: string | null; offset: number | null }>;

afterEach(() => {
  cleanup();
});

function makeWorld(positions: Positions, armed: boolean, end: number) {
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "clientHeight", { value: 600 });
  const card = document.createElement("div");
  card.dataset.streamItem = "b";
  card.getBoundingClientRect = () => {
    const top = 50 + (300 - scroller.scrollTop);
    return { top, bottom: top + 200 } as DOMRect;
  };
  scroller.getBoundingClientRect = () => ({ top: 50 }) as DOMRect;
  scroller.append(card);
  document.body.append(scroller);
  const hands = { count: 0 };
  const ensure = vi.fn();
  const model = {
    scroller,
    place: "news" as const,
    items: [{ id: "a" }, { id: "b" }],
    addressedId: null,
    actionId: null,
    keyboardOpened: null,
    entered: null,
    read: { hands: () => hands.count },
  } as unknown as StreamModel;
  const viewport = {
    ids: ["a", "b"],
    start: 0,
    end,
    armed,
    browserRestore: false,
    ensure,
  } as unknown as Viewport;
  const visits = { cursors: new Set<string>(), positions };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <StreamVisits.Provider value={visits}>{children}</StreamVisits.Provider>
  );
  const result = renderHook(() => useStreamClips(model, false, null, viewport), { wrapper });
  return { scroller, hands, ensure, viewport, ...result };
}

function seedSaved(): Positions {
  return new Map([["news", { top: 320, id: "b", offset: -20 }]]);
}

it("a hand scroll before the window arms keeps the reader's place, not the saved one", () => {
  const positions = seedSaved();
  const { scroller, hands, viewport, rerender, unmount } = makeWorld(positions, false, 2);
  hands.count += 1;
  scroller.scrollTop = 90;
  viewport.armed = true;
  rerender();
  expect(scroller.scrollTop).toBe(90);
  unmount();
  expect(positions.get("news")?.top).toBe(90);
});

it("a hand after the first window still beats restoring the saved place", () => {
  const positions = seedSaved();
  const { scroller, hands, ensure, viewport, rerender } = makeWorld(positions, true, 1);
  expect(ensure).toHaveBeenCalledTimes(1);
  expect(ensure).toHaveBeenCalledWith(1);
  hands.count += 1;
  scroller.scrollTop = 90;
  viewport.end = 2;
  rerender();
  expect(ensure).toHaveBeenCalledTimes(1);
  expect(scroller.scrollTop).toBe(90);
});

it("with no hand scroll the saved place still wins", () => {
  const { scroller, viewport, rerender } = makeWorld(seedSaved(), true, 1);
  viewport.end = 2;
  rerender();
  expect(scroller.scrollTop).toBe(320);
});
