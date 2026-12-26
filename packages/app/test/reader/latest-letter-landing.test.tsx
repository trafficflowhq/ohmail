/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READER_DOM, scrollerOf } from "../../src/reader/read-dom.js";
import { letter, mountReader } from "./support/mail.js";

/**
 * THE WAY TO THE LATEST MESSAGE and the keyboard: a press made while the button holds the keyboard hands focus to the
 * column's scroller, so the read rule keeps running; a press from elsewhere leaves the focus where it stood.
 */

const thread = { threadId: "t1" };
const LETTERS = ["a", "b", "c"].map((id, i) =>
  letter(id, { ...thread, date: new Date(Date.UTC(2026, 10, 10 + i, 9)).toISOString() }),
);

/** The layout a browser would give; change it and call `grow()` as landing bodies would. */
const geo = { tops: [0, 900, 1800], height: 3000 };

function rect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    left: 0,
    right: 600,
    width: 600,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function layOut(): HTMLElement {
  const scroller = scrollerOf(document.querySelector(READER_DOM.stopsRoot!)!)!;
  Object.defineProperty(scroller, "clientHeight", { value: 800, configurable: true });
  Object.defineProperty(scroller, "scrollHeight", { get: () => geo.height, configurable: true });
  scroller.getBoundingClientRect = () => rect(0, 800);
  LETTERS.forEach((m, i) => {
    const panel = document.querySelector<HTMLElement>(`[data-conv-id="${m.id}"]`)!;
    panel.getBoundingClientRect = () => rect(geo.tops[i]! - scroller.scrollTop, 800);
  });
  grow();
  return scroller;
}
/** A layout change: what the walk measures again a frame later. */
function grow(): void {
  act(() => {
    window.dispatchEvent(new Event("resize"));
    vi.advanceTimersByTime(50);
  });
}
const squaresOf = () =>
  screen.getByRole("group", { name: "3 messages, 3 unread" }).querySelectorAll<HTMLElement>("[data-square]");
const way = () => screen.queryByRole("button", { name: "Latest message", hidden: true });

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  geo.tops = [0, 900, 1800];
  geo.height = 3000;
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the way to the latest message and the keyboard", () => {
  it("a focused press hands the keyboard to the column, an unfocused one leaves it where it stood", () => {
    mountReader({ letters: LETTERS, open: "a" });
    const scroller = layOut();
    fireEvent.click(squaresOf()[0]!);
    act(() => {
      way()!.focus();
    });
    fireEvent.click(way()!);
    grow();
    expect(document.activeElement).toBe(scroller);
    const jump = document.querySelector<HTMLButtonElement>('button[aria-label="Latest message"]');
    expect(jump?.getAttribute("aria-hidden")).toBe("true");
    expect(jump?.getAttribute("tabindex")).toBe("-1");

    // A press made without the button holding the keyboard: the focus stays where it was.
    fireEvent.click(squaresOf()[0]!);
    grow();
    const temp = document.createElement("button");
    document.body.append(temp);
    act(() => {
      temp.focus();
    });
    fireEvent.click(way()!);
    grow();
    expect(document.activeElement).toBe(temp);
    temp.remove();
  });
});
