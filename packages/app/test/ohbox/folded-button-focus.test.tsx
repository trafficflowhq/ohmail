/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { rowOf, useRowFocusFollow } from "../../src/ohbox/keyboard.js";

/** One list: the scroller, a row folding a newer and an older letter under its button, and (on ask) a row of its own. */
function standList(withOlderRow: boolean): {
  scroller: HTMLElement;
  button: HTMLElement;
  older: HTMLElement | null;
} {
  const section = document.createElement("section");
  section.className = "fr-list";
  const scroller = document.createElement("div");
  scroller.className = "ob-scroll";
  scroller.tabIndex = -1;
  const row = document.createElement("div");
  row.className = "oh-row";
  row.dataset.id = "new";
  row.dataset.ids = "new old";
  const button = document.createElement("button");
  button.className = "oh-row-open";
  row.append(button);
  section.append(scroller, row);
  let older: HTMLElement | null = null;
  if (withOlderRow) {
    const olderRow = document.createElement("div");
    olderRow.className = "oh-row";
    olderRow.dataset.id = "old";
    older = document.createElement("button");
    older.className = "oh-row-open";
    olderRow.append(older);
    section.append(olderRow);
  }
  document.body.append(section);
  return { scroller, button, older };
}

afterEach(() => {
  cleanup();
  document.querySelector("section.fr-list")?.remove();
});

it("keeps the keyboard on the button of the row that folds the older letter", () => {
  const { scroller, button } = standList(false);
  scroller.focus();
  expect(document.activeElement).toBe(scroller);
  renderHook(() => useRowFocusFollow("old", () => document));
  expect(document.activeElement).toBe(button);
  expect(rowOf(document, "old")).toBe(button.parentElement);
});

it("lets a row's own id win over the folded list, and an unfinished id stands for no row", () => {
  const { scroller, button, older } = standList(true);
  scroller.focus();
  renderHook(() => useRowFocusFollow("old", () => document));
  expect(document.activeElement).toBe(older);
  expect(document.activeElement).not.toBe(button);
  expect(rowOf(document, "old")).toBe(older?.parentElement);
  expect(rowOf(document, "ol")).toBeNull();
});
