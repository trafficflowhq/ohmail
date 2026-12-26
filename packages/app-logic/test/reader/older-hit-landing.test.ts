/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useThreadWalk } from "../../src/reader/thread-walk.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * A search that opens a newest-first conversation on an older letter: the column must land that letter on the
 * reading line, not at the top the newest-first landing keeps for the latest letter.
 */

const messages = [
  { id: "a", unread: false },
  { id: "b", unread: false },
] as EngineMessage[];

function world() {
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "clientHeight", { value: 400 });
  Object.defineProperty(scroller, "scrollHeight", { value: 1600 });
  const letters: Record<string, HTMLElement> = {};
  for (const id of ["a", "b"]) {
    const letter = document.createElement("div");
    letter.setAttribute("data-conv-id", id);
    letter.setAttribute("data-body-ready", "");
    letter.getBoundingClientRect = () => {
      const top = (id === "a" ? 0 : 500) - scroller.scrollTop;
      const bottom = (id === "a" ? 500 : 1300) - scroller.scrollTop;
      return new DOMRect(0, top, 400, bottom - top);
    };
    scroller.append(letter);
    letters[id] = letter;
  }
  return { scroller, letters };
}

type World = ReturnType<typeof world>;

function open(w: World, target: string, onEnter: () => void) {
  return renderHook(() =>
    useThreadWalk({
      scroller: w.scroller,
      messages,
      openedId: target,
      initialId: target,
      anchor: true,
      newestFirst: true,
      onEnter,
    }),
  ).result;
}

const topOf = (w: World, id: string): number => w.letters[id]!.getBoundingClientRect().top;

describe("a search hit on an older letter of a newest-first column", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("lands the older letter on the reading line", () => {
    const w = world();
    const onEnter = vi.fn();
    const walk = open(w, "b", onEnter);
    expect(walk.current.here).toBe(1);
    expect(w.scroller.scrollTop).toBe(486);
    expect(topOf(w, "b")).toBe(14);
    expect(onEnter).not.toHaveBeenCalled();
  });

  it("holds the newest letter at the column's top", () => {
    const w = world();
    const onEnter = vi.fn();
    const walk = open(w, "a", onEnter);
    expect(walk.current.here).toBe(0);
    expect(w.scroller.scrollTop).toBe(0);
    expect(onEnter).not.toHaveBeenCalled();
  });
});
