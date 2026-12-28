/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READER_DOM, scrollerOf } from "../../src/reader/read-dom.js";
import { letter, mountReader } from "./support/mail.js";

/**
 * The conversation's name once the way to the latest message has landed: the scroller that takes the keyboard is a
 * region named by the thread's subject, so a screen reader reads where the keyboard went.
 */

const thread = { threadId: "t1" };
const LETTERS = ["a", "b", "c"].map((id, i) =>
  letter(id, { ...thread, date: new Date(Date.UTC(2026, 10, 10 + i, 9)).toISOString() }),
);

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

describe("the conversation's name after the way to the latest message", () => {
  it("the scroller that takes the keyboard is a region named by the thread's subject", () => {
    mountReader({ letters: LETTERS, open: "a" });
    const scroller = layOut();
    fireEvent.click(squaresOf()[0]!);
    act(() => {
      way()!.focus();
    });
    fireEvent.click(way()!);
    grow();
    expect(document.activeElement).toBe(scroller);
    expect(screen.getByRole("region", { name: "Kiln schedule" })).toBe(scroller);
  });

  it("the way back to the latest rests out of the way once it has landed", () => {
    mountReader({ letters: LETTERS, open: "a" });
    layOut();
    fireEvent.click(squaresOf()[0]!);
    act(() => {
      way()!.focus();
    });
    fireEvent.click(way()!);
    grow();
    const jump = document.querySelector<HTMLButtonElement>('button[aria-label="Latest message"]');
    expect(jump?.getAttribute("aria-hidden")).toBe("true");
    expect(jump?.getAttribute("tabindex")).toBe("-1");
  });
});
