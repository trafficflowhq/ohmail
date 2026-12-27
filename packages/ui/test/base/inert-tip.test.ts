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

it("shows no tip when the parent took over before the rest was out", () => {
  const { parent, button } = holder();
  fireEvent.pointerOver(button);
  parent.setAttribute("inert", "");
  vi.advanceTimersByTime(TIP_REST_MS);
  expect(tip()).toBeNull();
});

it("takes the tip away when the parent turns inert after the tip stood", () => {
  const { parent, button } = holder();
  fireEvent.pointerOver(button);
  vi.advanceTimersByTime(TIP_REST_MS);
  expect(tip()?.textContent).toContain("Open menu");
  parent.setAttribute("inert", "");
  vi.advanceTimersByTime(250);
  expect(tip()).toBeNull();
});
