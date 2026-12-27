/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaceMenu, type PlaceMenuModel } from "../../src/reader/actions/PlaceMenu.js";

/*
 * A shifted letter in the pill's popover is not a place shortcut: it claims the key so nothing further acts,
 * but chooses no place, closes nothing and opens no card. An uppercase key without Shift is one press.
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

describe("the place popover and a shifted letter", () => {
  it("claims a shifted letter and routes nothing", () => {
    const { model, close } = setup();
    const menu = screen.getByRole("menu");
    const out = [
      fireEvent.keyDown(menu, { key: "X", shiftKey: true }),
      fireEvent.keyDown(menu, { key: "R", shiftKey: true }),
      fireEvent.keyDown(menu, { key: "S", shiftKey: true }),
    ];
    expect(model.choose).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(model.openCard).not.toHaveBeenCalled();
    expect(out).toEqual([true, true, true]);
  });

  it("consumes an uppercase destination key and routes with the anchor button", () => {
    const { model, close, button } = setup();
    const menu = screen.getByRole("menu");
    expect(fireEvent.keyDown(menu, { key: "R" })).toBe(false);
    expect(close).toHaveBeenCalledTimes(1);
    expect(model.choose).toHaveBeenCalledTimes(1);
    expect(model.choose).toHaveBeenCalledWith("reads", button);
    expect(model.openCard).not.toHaveBeenCalled();
  });
});
