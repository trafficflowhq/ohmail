/** @vitest-environment jsdom */
/** The keys follow the arrows from a row's small button to the row the cursor went to. */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useRowFocusFollow } from "../../src/ohbox/keyboard.js";

interface List {
  /** Row one's small button: the one the arrows start from. */
  verb: HTMLElement;
  /** Row two's own button, where the keys land. */
  secondOpen: HTMLElement;
  /** Row two's small button. */
  secondVerb: HTMLElement;
  field: HTMLElement;
}

function standList(): List {
  const root = document.createElement("div");
  const section = document.createElement("section");
  section.className = "fr-list";
  const scroller = document.createElement("div");
  scroller.className = "ob-scroll";
  section.append(scroller);
  const row = (id: string): [HTMLElement, HTMLElement, HTMLElement] => {
    const slot = document.createElement("div");
    slot.className = "oh-row-slot";
    const rowEl = document.createElement("div");
    rowEl.className = "oh-row";
    rowEl.dataset.id = id;
    const open = document.createElement("button");
    open.className = "oh-row-open";
    const verb = document.createElement("button");
    verb.className = "oh-row-verb";
    rowEl.append(open);
    slot.append(rowEl, verb);
    scroller.append(slot);
    return [slot, open, verb];
  };
  const [, , firstVerb] = row("cedar one");
  const [, secondOpen, secondVerb] = row("birch two");
  const field = document.createElement("input");
  root.append(section, field);
  document.body.append(root);
  return { verb: firstVerb, secondOpen, secondVerb, field };
}

afterEach(() => {
  cleanup();
  document.querySelector("body > div")?.remove();
});

it("carries the keyboard from a row's small button to the row the cursor went to", () => {
  const { verb, secondOpen } = standList();
  verb.focus();
  expect(document.activeElement).toBe(verb);
  renderHook(() => useRowFocusFollow("birch two", () => document));
  expect(document.activeElement).toBe(secondOpen);
});

it("leaves the keyboard where a small button with its menu open stands, and where a field holds it", () => {
  const { verb, secondOpen, field } = standList();
  verb.setAttribute("aria-expanded", "true");
  verb.focus();
  renderHook(() => useRowFocusFollow("birch two", () => document));
  expect(document.activeElement).toBe(verb);
  verb.setAttribute("aria-expanded", "false");
  field.focus();
  expect(document.activeElement).toBe(field);
  renderHook(() => useRowFocusFollow("birch two", () => document));
  expect(document.activeElement).toBe(field);
  expect(document.activeElement).not.toBe(secondOpen);
});

it("keeps the keyboard on a small button of the row that becomes the open row", () => {
  const { secondVerb } = standList();
  secondVerb.focus();
  expect(document.activeElement).toBe(secondVerb);
  renderHook(() => useRowFocusFollow("birch two", () => document));
  expect(document.activeElement).toBe(secondVerb);
});
