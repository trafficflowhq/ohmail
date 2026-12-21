/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WindowHostProvider } from "../../src/frame/windows.js";
import { letter, mountReader } from "./support/mail.js";

/*
 * A right-click inside a letter's own frame (a designed letter, or any letter after Show original) reaches no page
 * code: the frame runs no script. The desktop shuts the engine's menu there and offers the surface around the letter
 * the right-click as its own, on the frame (`engine-menu.ts`). The reader answers with the menu it opens beside the
 * letter, and adds Copy and Select all for the letter's text.
 */
const windows = { reserve: () => null, current: null, close: () => {}, title: () => {} };
function Windows({ children }: { children: ReactNode }) {
  return <WindowHostProvider host={windows}>{children}</WindowHostProvider>;
}

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  for (const frame of document.querySelectorAll("iframe.mb-frame")) frame.remove();
  Reflect.deleteProperty(document, "execCommand");
  cleanup();
});

function letterFrame(): { frame: HTMLIFrameElement; inner: Document } {
  const column = document.querySelector("[data-read-column]");
  if (!column) throw new Error("the reader drew no column");
  const frame = document.createElement("iframe");
  frame.className = "mb-frame";
  column.appendChild(frame);
  const inner = frame.contentDocument!;
  inner.body.innerHTML = "<p>Golden pears and plum cake</p>";
  return { frame, inner };
}

const items = () => screen.queryAllByRole("menuitem").map((item) => item.textContent);
const rightClick = (el: Element) => fireEvent.contextMenu(el, { button: 2, clientX: 40, clientY: 60 });

it("opens the letter's menu over its frame with Select all, and Copy once text in it is selected", () => {
  mountReader({ letters: [letter("m1", { unread: false })], open: "m1", wrapper: Windows });
  const { frame, inner } = letterFrame();
  expect(rightClick(frame), "the engine's menu stayed open beside the letter's").toBe(false);
  expect(items()[0]).toBe("Select all");
  expect(items()).toEqual(expect.arrayContaining(["Reply", "Forward"]));
  expect(items()).not.toContain("Copy");
  fireEvent.click(screen.getByRole("menuitem", { name: "Select all" }));
  expect(inner.getSelection()!.toString()).toBe("Golden pears and plum cake");

  rightClick(frame);
  expect(items().slice(0, 2)).toEqual(["Copy", "Select all"]);
  const copied = vi.fn(() => true);
  inner.execCommand = copied;
  document.execCommand = () => false;
  fireEvent.click(screen.getByRole("menuitem", { name: "Copy" }));
  expect(copied).toHaveBeenCalledWith("copy");
  expect(items(), "the menu stayed open after Copy").toEqual([]);
});

it("keeps Copy and Select all out of the menu beside the letter", () => {
  mountReader({ letters: [letter("m1", { unread: false })], open: "m1", wrapper: Windows });
  letterFrame();
  rightClick(document.querySelector("[data-read-column]")!);
  expect(items()).toEqual(expect.arrayContaining(["Reply", "Forward"]));
  expect(items()).not.toContain("Select all");
});
