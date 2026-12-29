/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode, RefObject } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { FrameContext, type FrameInner } from "../src/frame/commands.js";
import { useQuickReturn } from "../src/place-list/quick-return.js";
const paint = vi.hoisted(() => ({ callbacks: [] as Array<() => void>, cancel: vi.fn() }));

vi.mock("@ohmail/app-logic/lists/quick-find", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/lists/quick-find")>();
  return { ...actual, useQuickStore: () => ({ setQuickWords: () => {}, typeQuickWords: () => {} }) };
});
vi.mock("@ohmail/app-logic/lists/visit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/lists/visit")>();
  const afterPaint = (_el: HTMLElement | null, cb: () => void) => {
    paint.callbacks.push(cb);
    return paint.cancel;
  };
  return { ...actual, afterPaint };
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function world() {
  paint.callbacks = [];
  paint.cancel.mockClear();
  const root = document.createElement("div");
  root.className = "fr-main";
  const input = document.createElement("input");
  const list = document.createElement("div");
  list.className = "pl-scroll";
  const reading = document.createElement("div");
  reading.className = "fr-reading";
  const sheet = document.createElement("div");
  sheet.className = "oh-sheet-scroll";
  reading.append(sheet);
  root.append(input, list, reading);
  document.body.append(root);
  const route = { place: "ohbox" as const, sub: null, open: null, stage: null, words: {} };
  const frame = { api: { route, host: { session: { scope: "one" } } } } as unknown as FrameInner;
  const inputRef: RefObject<HTMLInputElement | null> = { current: input };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <FrameContext.Provider value={frame}>{children}</FrameContext.Provider>
  );
  const view = renderHook(({ words }) => useQuickReturn("ohbox", words, inputRef), {
    wrapper,
    initialProps: { words: "" },
  });
  return { list, sheet, view };
}

/** Save at 320 and 620, filter a word, zero both offsets, then clear the word again. */
function clearCycle(list: HTMLElement, sheet: HTMLElement, view: ReturnType<typeof world>["view"]) {
  list.scrollTop = 320;
  sheet.scrollTop = 620;
  view.result.current("foo");
  view.rerender({ words: "foo" });
  list.scrollTop = 0;
  sheet.scrollTop = 0;
  view.result.current("");
  view.rerender({ words: "" });
}

it("a touchstart on the list keeps the place the swipe reached", () => {
  const { list, sheet, view } = world();
  clearCycle(list, sheet, view);
  list.dispatchEvent(new Event("touchstart", { bubbles: true }));
  list.scrollTop = 480;
  sheet.scrollTop = 0;
  paint.callbacks.at(-1)!();
  expect(list.scrollTop).toBe(480);
  expect(sheet.scrollTop).toBe(620);
});

it("a PageDown keydown on the list keeps the place the key reached", () => {
  const { list, sheet, view } = world();
  clearCycle(list, sheet, view);
  list.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", bubbles: true }));
  list.scrollTop = 480;
  sheet.scrollTop = 0;
  paint.callbacks.at(-1)!();
  expect(list.scrollTop).toBe(480);
  expect(sheet.scrollTop).toBe(620);
});

it("a zoom wheel and a plain wheel each keep only their own pane", () => {
  const { list, sheet, view } = world();
  clearCycle(list, sheet, view);
  list.dispatchEvent(new WheelEvent("wheel", { deltaY: 30, ctrlKey: true, bubbles: true }));
  sheet.dispatchEvent(new WheelEvent("wheel", { deltaY: 30, bubbles: true }));
  list.scrollTop = 0;
  sheet.scrollTop = 700;
  paint.callbacks.at(-1)!();
  expect(list.scrollTop).toBe(320);
  expect(sheet.scrollTop).toBe(700);
});
