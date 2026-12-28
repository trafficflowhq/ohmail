/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useListKeepsKeyboard } from "../../src/ohbox/keyboard.js";

/** A stable page for the keeper: the one document the place draws in. */
const page = (): Document => document;

/** The list's parts: a head button, a row with its open button, and siblings — the foot, a search field, a menu. */
function standPage(): {
  head: HTMLElement;
  item: HTMLElement;
  menu: HTMLElement;
  foot: HTMLElement;
  search: HTMLElement;
} {
  const section = document.createElement("section");
  section.className = "fr-list";
  const head = document.createElement("button");
  head.id = "head";
  const row = document.createElement("div");
  row.className = "oh-row";
  row.dataset.id = "x";
  row.dataset.open = "";
  const open = document.createElement("button");
  open.className = "oh-row-open";
  row.append(open);
  section.append(head, row);
  const foot = document.createElement("button");
  foot.id = "foot";
  const search = document.createElement("input");
  search.id = "search";
  const menu = document.createElement("div");
  menu.setAttribute("role", "menu");
  const item = document.createElement("button");
  item.id = "item";
  menu.append(item);
  document.body.append(section, foot, search, menu);
  return { head, item, menu, foot, search };
}

/** Two microtask turns: the removal and the queued returns both land by then. */
async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

it("gives the keyboard back to the opener when the menu goes with no further focus", async () => {
  const { head, item, menu } = standPage();
  const { unmount } = renderHook(() => useListKeepsKeyboard(page));
  head.focus();
  item.focus();
  menu.remove();
  await settle();
  expect(document.activeElement).toBe(head);
  unmount();
});

it("keeps the keyboard where a quick hand-off put it, never moving it back", async () => {
  const { head, foot, search, item, menu } = standPage();
  const { unmount } = renderHook(() => useListKeepsKeyboard(page));
  head.focus();
  item.focus();
  menu.remove();
  foot.focus();
  search.focus();
  await settle();
  expect(document.activeElement).toBe(search);
  unmount();
});

it("returns to the opener when the foot takes the keyboard after the menu went", async () => {
  const { head, foot, item, menu } = standPage();
  const { unmount } = renderHook(() => useListKeepsKeyboard(page));
  head.focus();
  item.focus();
  menu.remove();
  foot.focus();
  await settle();
  expect(document.activeElement).toBe(head);
  unmount();
});
