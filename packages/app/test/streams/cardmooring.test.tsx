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
  document.documentElement.style.removeProperty("--ui-zoom");
});

function makeWorld(zoom: number, positions: Positions) {
  document.documentElement.style.setProperty("--ui-zoom", String(zoom));
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "clientHeight", { value: 600 });
  const card = document.createElement("div");
  card.dataset.streamItem = "a";
  card.getBoundingClientRect = () => {
    const top = 50 + (300 - scroller.scrollTop) * zoom;
    return { top, bottom: top + 200 * zoom } as DOMRect;
  };
  scroller.getBoundingClientRect = () => ({ top: 50 }) as DOMRect;
  scroller.append(card);
  document.body.append(scroller);
  const model = {
    scroller,
    place: "news" as const,
    items: [{ id: "a" }],
    addressedId: null,
    actionId: null,
    keyboardOpened: null,
    entered: null,
  } as unknown as StreamModel;
  const viewport = {
    ids: ["a"],
    start: 0,
    end: 1,
    armed: true,
    browserRestore: false,
    ensure: vi.fn(),
  } as unknown as Viewport;
  const visits = { cursors: new Set<string>(), positions };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <StreamVisits.Provider value={visits}>{children}</StreamVisits.Provider>
  );
  return { scroller, model, viewport, wrapper };
}

function run(zoom: number) {
  const positions: Positions = new Map();
  const { scroller, model, viewport, wrapper } = makeWorld(zoom, positions);
  scroller.scrollTop = 320;
  const first = renderHook(() => useStreamClips(model, false, null, viewport), { wrapper });
  first.unmount();
  const savedOffset = positions.get("news")?.offset ?? null;
  scroller.scrollTop = 0;
  const second = renderHook(() => useStreamClips(model, false, null, viewport), { wrapper });
  const restored = scroller.scrollTop;
  second.unmount();
  return { savedOffset, restored };
}

it("a card stays at the same place in the pane at a larger text size", () => {
  const { savedOffset, restored } = run(1.25);
  expect(savedOffset).toBe(-20);
  expect(restored).toBe(320);
});

it("a card stays at the same place in the pane at the default text size", () => {
  const { savedOffset, restored } = run(1);
  expect(savedOffset).toBe(-20);
  expect(restored).toBe(320);
});
