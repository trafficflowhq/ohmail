/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaceMenu, type PlaceMenuModel } from "../../src/reader/actions/PlaceMenu.js";

/*
 * An unfinished word in the pill's popover belongs to the input method, not to the menu: a composing r or s must
 * choose no place, close nothing and open no card, and the event keeps its default for the input method.
 */

function makePlace(): { model: PlaceMenuModel; close: ReturnType<typeof vi.fn> } {
  const close = vi.fn();
  return {
    model: {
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
    },
    close,
  };
}

function setup() {
  const { model, close } = makePlace();
  const bar = document.createElement("div");
  bar.className = "oh-actionpanel-bar";
  const button = document.createElement("button");
  button.setAttribute("aria-label", "place pill");
  bar.append(button);
  document.body.append(bar);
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

describe("the place popover and an unfinished word", () => {
  it("leaves a composing key to the input method and routes nothing", () => {
    const { model, close } = setup();
    const menu = screen.getByRole("menu");
    expect(fireEvent.keyDown(menu, { key: "r", isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(menu, { key: "r", keyCode: 229 })).toBe(true);
    expect(fireEvent.keyDown(menu, { key: "s", keyCode: 229 })).toBe(true);
    expect(model.choose).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(model.openCard).not.toHaveBeenCalled();
  });

  it("routes the sender on a plain destination key", () => {
    const { model, close, button } = setup();
    const menu = screen.getByRole("menu");
    expect(fireEvent.keyDown(menu, { key: "r" })).toBe(false);
    expect(close).toHaveBeenCalledTimes(1);
    expect(model.choose).toHaveBeenCalledTimes(1);
    expect(model.choose).toHaveBeenCalledWith("reads", button);
    expect(model.openCard).not.toHaveBeenCalled();
  });
});
