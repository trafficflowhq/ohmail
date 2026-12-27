/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useThreadWalk } from "../../src/reader/thread-walk.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A press or a drag in a pane beside the column keeps the open held; inside the scroller it lets it go. */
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

function appendScrollerAndSibling(w: World): HTMLElement {
  const sibling = document.createElement("div");
  document.body.append(w.scroller, sibling);
  return sibling;
}

describe("a gesture in a pane beside the column", () => {
  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
  });

  for (const type of ["pointerdown", "touchmove"]) {
    it(`a ${type} over another pane leaves the open's letter held`, () => {
      const w = world();
      const sibling = appendScrollerAndSibling(w);
      const walk = open(w);
      expect(topOf(w, "b")).toBe(14);
      act(() => {
        sibling.dispatchEvent(new Event(type, { bubbles: true }));
      });
      act(() => {
        w.grow(80);
        walk.current.refreshLayout();
      });
      expect(w.scroller.scrollTop).toBe(566);
      expect(topOf(w, "b")).toBe(14);
    });
  }

  it("a touchmove on a letter inside the scroller lets the open go", () => {
    const w = world();
    document.body.append(w.scroller);
    const walk = open(w);
    act(() => {
      w.letters.a!.dispatchEvent(new Event("touchmove", { bubbles: true }));
    });
    act(() => {
      w.grow(80);
      walk.current.refreshLayout();
    });
    expect(w.scroller.scrollTop).toBe(486);
    expect(topOf(w, "b")).toBe(94);
  });
});
