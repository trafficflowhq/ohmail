// @vitest-environment jsdom
/**
 * WHICH LETTER'S FILES MAY COME BEFORE A PRESS: the one a person reads, and no other letter of its conversation; none
 * where the room is only peeked at, and none whose place in the lists nobody knows.
 */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { hideMessages } from "@ohmail/app-logic/press/delete-undo";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { READER_DOM, scrollerOf } from "../../src/reader/read-dom.js";
import type { ReaderFiles } from "../../src/reader/ports.js";
import { letter, mountReader } from "./support/mail.js";

let interest: string[];
const door: ReaderFiles = {
  hold: () => () => {},
  readAhead: (id) => {
    interest.push(id);
    return () => interest.push(`left ${id}`);
  },
  itemsOf: () => ({ state: "ready", items: [] }),
  open: () => {},
  ensure: () => {},
  downloadAll: () => {},
  downloadingAll: () => false,
  cidImagesOf: () => new Map(),
  needCidImages: () => {},
};
const at = (day: number) => new Date(Date.UTC(2026, 10, day, 9)).toISOString();
const THREAD = [1, 2, 3].map((day) => letter(`m${day}`, { threadId: "t", date: at(day) }));

/** Three letters of 900 under one another in a column 800 high: jsdom lays nothing out itself. */
function layOut(): void {
  const scroller = scrollerOf(document.querySelector(READER_DOM.stopsRoot!))!;
  const rect = (top: number) =>
    ({ top, bottom: top + 800, left: 0, right: 600, width: 600, height: 800 }) as DOMRect;
  Object.defineProperty(scroller, "clientHeight", { value: 800 });
  Object.defineProperty(scroller, "scrollHeight", { value: 3000 });
  scroller.getBoundingClientRect = () => rect(0);
  THREAD.forEach(({ id }, i) => {
    const letter = document.querySelector<HTMLElement>(`[data-conv-id="${id}"]`)!;
    letter.getBoundingClientRect = () => rect(i * 900 - scroller.scrollTop);
  });
  act(() => {
    window.dispatchEvent(new Event("resize"));
    vi.advanceTimersByTime(50);
  });
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  interest = [];
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("the letter being read, once, and it is over when it is closed", () => {
  const { view } = mountReader({ letters: [letter("m1")], open: "m1", parts: { files: door } });
  expect(interest).toEqual(["m1"]);
  view.unmount();
  expect(interest).toEqual(["m1", "left m1"]);
});

it("in a conversation the letter a person is at, and the next one once they move on", () => {
  mountReader({ letters: THREAD, open: "m3", parts: { files: door } });
  expect(interest).toEqual(["m3"]);
  const current = () => document.querySelector("[data-conv-id][aria-current]")?.getAttribute("data-conv-id");
  expect(current()).toBe("m3");
  layOut();
  fireEvent.click(screen.getByRole("button", { name: /^Message 1 of 3/ }));
  act(() => void vi.advanceTimersByTime(50));
  expect(current(), "the walk did not move; this case has no meaning").toBe("m1");
  expect(interest).toEqual(["m3", "left m3", "m1"]);
});

it("no letter that the lists do not present", () => {
  mountReader({
    letters: [letter("m1")],
    open: "m1",
    parts: { files: door },
    presented: (raw) => hideMessages(raw, new Set(["m1"])),
  });
  expect(interest).toEqual([]);
});
