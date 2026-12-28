/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FrameReports } from "@ohmail/app/frame";
import { afterEach, describe, expect, it, vi } from "vitest";

import { openLetterMenu, shutEnginePageMenu } from "../src/engine-menu.js";
import { LinkMenu } from "../src/LinkMenu.js";

/* A letter's Copy while an earlier link-address write is still pending: the late refusal of that write must not speak. */
const NOT_COPIED = "Select the link and copy it again";
const morning = "https://kiosk.test/morning";
const BOX = { left: 100, top: 50, right: 700, bottom: 450, width: 600, height: 400, x: 100, y: 50 };

const rightClick = (el: Element): boolean => {
  fireEvent.mouseDown(el, { button: 2 });
  return fireEvent.contextMenu(el, { button: 2, clientX: 30, clientY: 40 });
};
const saidCount = (): number => (document.body.textContent?.split(NOT_COPIED).length ?? 1) - 1;

const realClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
let dispose: (() => void) | null = null;
let written: string[] = [];
let waits: Array<{ resolve: () => void; reject: (why: Error) => void }> = [];

function stubDeferred(): void {
  written = [];
  waits = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: (text: string) =>
        new Promise<void>((resolve, reject) => {
          written.push(text);
          waits.push({ resolve, reject });
        }),
    },
  });
}

function letterIn(surface: HTMLElement, html: string) {
  const frame = document.createElement("iframe");
  frame.className = "mb-frame";
  surface.appendChild(frame);
  const inner = frame.contentDocument!;
  inner.body.innerHTML = html;
  frame.getBoundingClientRect = () => ({ ...BOX, toJSON: () => BOX }) as DOMRect;
  document.elementFromPoint = (x: number, y: number) =>
    x >= BOX.left && x <= BOX.right && y >= BOX.top && y <= BOX.bottom ? frame : document.body;
  inner.elementFromPoint = () => inner.body;
  return { frame, inner };
}

function mount(): void {
  dispose = shutEnginePageMenu(document);
  render(
    <FrameReports>
      <a href={morning}>Morning letter</a>
      <LinkMenu />
    </FrameReports>,
  );
}

afterEach(() => {
  dispose?.();
  dispose = null;
  for (const frame of document.querySelectorAll("iframe.mb-frame")) frame.remove();
  Reflect.deleteProperty(document, "elementFromPoint");
  Reflect.deleteProperty(document, "execCommand");
  window.getSelection()?.removeAllRanges();
  if (realClipboard) Object.defineProperty(navigator, "clipboard", realClipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
  cleanup();
});

describe("a letter's copy after a pending link-address copy", () => {
  it.each([
    { copies: true, said: 0, when: "when the letter's copy took" },
    { copies: false, said: 1, when: "when neither copy command copied" },
  ])("keeps the late link refusal quiet $when", async ({ copies, said }) => {
    stubDeferred();
    mount();
    expect(rightClick(screen.getByRole("link", { name: "Morning letter" }))).toBe(false);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy link address" }));
    const { inner } = letterIn(document.body, "<p>Golden pears and plum cake</p>");
    const innerCopy = vi.fn(() => copies);
    inner.execCommand = innerCopy;
    document.execCommand = () => false;
    act(() => openLetterMenu(document, { x: 240, y: 130 }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Select all" }));
    act(() => openLetterMenu(document, { x: 240, y: 130 }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy" }));
    expect(innerCopy).toHaveBeenCalledTimes(1);
    await act(async () => {
      waits[0]?.reject(new Error("late refusal"));
    });
    await act(async () => {});
    expect(written).toEqual([morning]);
    expect(saidCount()).toBe(said);
  });
});