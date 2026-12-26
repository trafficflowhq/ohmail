/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { QuickCapture } from "../../src/place-list/quick-return.js";
import { useFilterPosition } from "../../src/stream/filter-position.js";

const flags = vi.hoisted(() => ({ filtering: false }));

vi.mock("@ohmail/app-logic/lists/quick-find", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/lists/quick-find")>();
  return { ...actual, useFiltering: () => flags.filtering };
});

type Params = Parameters<typeof useFilterPosition>;

afterEach(() => {
  cleanup();
  document.documentElement.style.removeProperty("--ui-zoom");
});

function world(zoom: number) {
  document.documentElement.style.setProperty("--ui-zoom", String(zoom));
  const scroller = document.createElement("div");
  const card = document.createElement("div");
  card.dataset.streamItem = "a";
  card.getBoundingClientRect = () => {
    const top = (300 - scroller.scrollTop) * zoom;
    return { top, bottom: (500 - scroller.scrollTop) * zoom } as DOMRect;
  };
  scroller.append(card);
  document.body.append(scroller);
  const capture = { current: null as (() => void) | null };
  const model = { place: "news", scroller, read: { own: (fn: () => void) => fn() } } as unknown as Params[0];
  const viewport = { ids: ["a"], start: 0, end: 1, armed: true, ensure: vi.fn() } as unknown as Params[1];
  const landed = { current: null } as unknown as Params[3];
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QuickCapture.Provider value={capture}>{children}</QuickCapture.Provider>
  );
  const view = renderHook(() => useFilterPosition(model, viewport, null, landed, null, () => {}), {
    wrapper,
  });
  return { scroller, capture, view };
}

function run(zoom: number) {
  const { scroller, capture, view } = world(zoom);
  scroller.scrollTop = 320;
  capture.current!();
  flags.filtering = true;
  view.rerender();
  scroller.scrollTop = 0;
  flags.filtering = false;
  view.rerender();
  return scroller.scrollTop;
}

it("clearing the filter returns to the same line at a larger text size", () => {
  expect(run(1.25)).toBe(320);
});

it("clearing the filter returns to the same line at the default text size", () => {
  expect(run(1)).toBe(320);
});
