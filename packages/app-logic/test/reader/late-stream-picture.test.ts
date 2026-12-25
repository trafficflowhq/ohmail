/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useThreadWalk } from "../../src/reader/thread-walk.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * THE LATE PICTURE in a shared stream. Its letters wait on proxied picture slots, which the proxy may hold to
 * its fetch budget; a picture landing after the column's six-second ceiling must still find the open's letter
 * held. A hand gesture or the stream's own longer ceiling still lets the open go.
 */

const messages = [
  { id: "a", unread: false },
  { id: "b", unread: false },
] as EngineMessage[];

function world() {
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "clientHeight", { value: 400 });
  Object.defineProperty(scroller, "scrollHeight", { value: 1600 });
  const scope = document.createElement("div");
  scroller.append(scope);
  let growth = 0;
  const letters: Record<string, HTMLElement> = {};
  for (const id of ["a", "b"]) {
    const letter = document.createElement("div");
    letter.setAttribute("data-conv-id", id);
    letter.setAttribute("data-body-ready", "");
    letter.getBoundingClientRect = () => {
      const top = (id === "a" ? 0 : 500 + growth) - scroller.scrollTop;
      const bottom = (id === "a" ? 500 + growth : 1300) - scroller.scrollTop;
      return new DOMRect(0, top, 400, bottom - top);
    };
    scope.append(letter);
    letters[id] = letter;
  }
  return {
    scroller,
    scope,
    letters,
    grow: (px: number) => {
      growth = px;
    },
  };
}

type World = ReturnType<typeof world>;

function open(w: World) {
  return renderHook(() =>
    useThreadWalk({
      scroller: w.scroller,
      scope: w.scope,
      messages,
      openedId: "b",
      anchor: true,
      initialId: "b",
      onEnter: () => {},
    }),
  ).result;
}

const topOf = (w: World, id: string): number => w.letters[id]!.getBoundingClientRect().top;

describe("the open's letter under a picture that lands late", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("a picture landing at seven seconds still finds the open's letter held", () => {
    const w = world();
    const walk = open(w);
    expect(w.scroller.scrollTop).toBe(486);
    act(() => {
      vi.advanceTimersByTime(7000);
    });
    act(() => {
      w.grow(80);
      walk.current.refreshLayout();
    });
    expect(w.scroller.scrollTop).toBe(566);
    expect(topOf(w, "b")).toBe(14);
  });

  it("a hand's wheel just before the picture lets the open go", () => {
    const w = world();
    const walk = open(w);
    act(() => {
      w.scroller.ownerDocument.defaultView?.dispatchEvent(new WheelEvent("wheel"));
    });
    act(() => {
      w.grow(80);
      walk.current.refreshLayout();
    });
    expect(w.scroller.scrollTop).toBe(486);
    expect(topOf(w, "b")).toBe(94);
  });

  it("once a picture slot's fifteen seconds have gone by the open lets go too", () => {
    const w = world();
    const walk = open(w);
    act(() => {
      vi.advanceTimersByTime(15001);
    });
    act(() => {
      w.grow(80);
      walk.current.refreshLayout();
    });
    expect(w.scroller.scrollTop).toBe(486);
  });
});
