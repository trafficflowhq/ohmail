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

/** jsdom lays nothing out: the control is handed the box it would stand in. */
function holder(): HTMLButtonElement {
  const parent = document.body.appendChild(document.createElement("div"));
  const button = parent.appendChild(document.createElement("button"));
  button.getBoundingClientRect = () => new DOMRect(100, 100, 32, 32);
  button.dataset.tip = "Open menu";
  return button;
}

const tip = () => document.querySelector<HTMLElement>(".oh-tip[data-on]");

/** The page goes into history and comes back; no blur, no fresh pointer input. */
function leaving() {
  window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
  window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
}

it("shows no tip that was still waiting when the page went away and came back", () => {
  const button = holder();
  fireEvent.pointerOver(button);
  leaving();
  vi.advanceTimersByTime(TIP_REST_MS);
  expect(tip()).toBeNull();
});

it("takes a standing tip away when the page goes away, and shows one anew on a later rest", () => {
  const button = holder();
  fireEvent.pointerOver(button);
  vi.advanceTimersByTime(TIP_REST_MS);
  expect(tip()?.textContent).toContain("Open menu");
  leaving();
  expect(tip()).toBeNull();
  fireEvent.pointerOver(button);
  vi.advanceTimersByTime(TIP_REST_MS);
  expect(tip()?.textContent).toContain("Open menu");
  leaving();
  expect(tip()).toBeNull();
  vi.advanceTimersByTime(TIP_REST_MS);
  expect(tip()).toBeNull();
});
