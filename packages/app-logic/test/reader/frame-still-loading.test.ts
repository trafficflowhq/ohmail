/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useThreadWalk } from "../../src/reader/thread-walk.js";

/**
 * A conversation opened while a letter's frame is still loading: the frame has a document by then, and no page in it.
 * The column reads the line it stands on out of that frame, and must do without.
 */
const messages = [
  { id: "a", unread: false },
  { id: "b", unread: false },
] as EngineMessage[];

beforeEach(() => vi.stubGlobal("ResizeObserver", undefined));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function world() {
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "clientHeight", { value: 400 });
  Object.defineProperty(scroller, "scrollHeight", { value: 1600 });
  const asked = vi.fn(() => null);
  for (const [id, from, to] of [
    ["a", 0, 500],
    ["b", 500, 1300],
  ] as const) {
    const letter = document.createElement("div");
    letter.setAttribute("data-conv-id", id);
    letter.setAttribute("data-body-ready", "");
    letter.getBoundingClientRect = () => new DOMRect(0, from - scroller.scrollTop, 400, to - from);
    const frame = document.createElement("iframe");
    frame.className = "mb-frame";
    frame.getBoundingClientRect = letter.getBoundingClientRect;
    const empty = new Document();
    Object.assign(empty, { caretRangeFromPoint: asked });
    Object.defineProperty(frame, "contentDocument", { value: empty });
    letter.append(frame);
    scroller.append(letter);
  }
  document.body.append(scroller);
  return { scroller, asked };
}

it("opens on the letter asked for while the frames have no page yet", () => {
  const { scroller, asked } = world();
  expect(scroller.querySelector("iframe")!.contentDocument!.documentElement).toBeNull();
  const open = () =>
    renderHook(() =>
      useThreadWalk({
        scroller,
        messages,
        openedId: "b",
        initialId: "b",
        anchor: true,
        newestFirst: true,
        onEnter: () => {},
      } as unknown as Parameters<typeof useThreadWalk>[0]),
    );
  const { rerender } = open();
  rerender();
  expect(scroller.scrollTop).toBeGreaterThan(0);
  expect(asked).not.toHaveBeenCalled();
});
