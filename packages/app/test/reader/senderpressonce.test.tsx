/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaceMenu, type PlaceMenuModel } from "../../src/reader/actions/PlaceMenu.js";

/*
 * A key already held when the popover opens is one press: its repeats must not choose a place, close the popover
 * or open the card again — only the first press acts.
 */

function setup() {
  const close = vi.fn();
  const model: PlaceMenuModel = {
    address: "someone@example.org",
    heading: "Goes to",
    current: null,
    places: [
      { dest: "reads", label: "News", icon: "news", key: "r" },
      { dest: "ohbox", label: "Ohbox", icon: "ohbox", key: "o" },
    ],
    card: "Sender card",
    choose: vi.fn(),
    openCard: vi.fn(),
  };
  const button = document.createElement("button");
  button.setAttribute("aria-label", "place pill");
  document.body.append(button);
  render(<PlaceMenu place={model} open anchor={{ current: button }} close={close} />);
  return { model, close, button };
}

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.clearAllMocks();
});

describe("the place popover and a held key", () => {
  it("lets a repeat of a held key change no place and act nothing", () => {
    const { model, close } = setup();
    const menu = screen.getByRole("menu");
    expect(fireEvent.keyDown(menu, { key: "r", repeat: true })).toBe(false);
    expect(fireEvent.keyDown(menu, { key: "x", repeat: true })).toBe(false);
    expect(close).not.toHaveBeenCalled();
    expect(model.choose).not.toHaveBeenCalled();
    expect(model.openCard).not.toHaveBeenCalled();
  });

  it("routes a fresh destination key once", () => {
    const { model, close, button } = setup();
    const menu = screen.getByRole("menu");
    expect(fireEvent.keyDown(menu, { key: "r" })).toBe(false);
    expect(close).toHaveBeenCalledTimes(1);
    expect(model.choose).toHaveBeenCalledTimes(1);
    expect(model.choose).toHaveBeenCalledWith("reads", button);
    expect(model.openCard).not.toHaveBeenCalled();
  });
});
