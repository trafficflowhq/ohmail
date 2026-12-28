/** @vitest-environment jsdom */
import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { armTips, TIP_REST_MS } from "../../src/base/index.js";

let disarm: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  disarm = armTips(window);
});

afterEach(() => {
  document.body.replaceChildren();
  disarm();
  cleanup();
  vi.useRealTimers();
});

/** jsdom lays nothing out: each control is handed the box it would stand in. */
function at(control: HTMLElement, left: number) {
  control.getBoundingClientRect = () => new DOMRect(left, 100, 32, 32);
  return control;
}

function holder(): { parent: HTMLDivElement; button: HTMLButtonElement } {
  const parent = document.body.appendChild(document.createElement("div"));
  const button = at(parent.appendChild(document.createElement("button")), 100);
  button.dataset.tip = "Open menu";
  return { parent, button };
}

const tip = () => document.querySelector<HTMLElement>(".oh-tip[data-on]");

it("takes the tip away when the control turns hidden in place under a standing tip", () => {
  const { button } = holder();
  fireEvent.pointerOver(button);
  vi.advanceTimersByTime(TIP_REST_MS);
  expect(tip()?.textContent).toContain("Open menu");
  button.style.visibility = "hidden";
  vi.advanceTimersByTime(250);
  expect(tip()).toBeNull();
});

it("shows no tip when the control turns hidden in place during the rest", () => {
  const { button } = holder();
  fireEvent.pointerOver(button);
  button.style.visibility = "hidden";
  vi.advanceTimersByTime(TIP_REST_MS);
  expect(tip()).toBeNull();
});

it("keeps the tip while visibility stays unchanged through a watch tick", () => {
  const { button } = holder();
  fireEvent.pointerOver(button);
  vi.advanceTimersByTime(TIP_REST_MS);
  expect(tip()?.textContent).toContain("Open menu");
  vi.advanceTimersByTime(250);
  expect(tip()?.textContent).toContain("Open menu");
});
