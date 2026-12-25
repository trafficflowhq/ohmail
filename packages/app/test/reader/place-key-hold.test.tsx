/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaceMenu, type PlaceMenuModel } from "../../src/reader/actions/PlaceMenu.js";

/*
 * A held s in the place popover is one press: the first open may open the sender card, the repeats must not close
 * the menu or open it again. Modifier presses belong to the browser, so they pass through untouched.
 */

function makePlace(): { model: PlaceMenuModel; close: ReturnType<typeof vi.fn> } {
  const close = vi.fn();
  return {
    model: {
      address: "someone@example.org",
      heading: "Goes to",
      current: null,
      places: [],
      card: "Sender card",
      choose: vi.fn(),
      openCard: vi.fn(),
    },
    close,
  };
}

function setup() {
  const { model, close } = makePlace();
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

describe("a held s in the place popover", () => {
  it("leaves close and openCard untouched while the key repeats", () => {
    const { model, close } = setup();
    const menu = screen.getByRole("menu");
    const held = fireEvent.keyDown(menu, { key: "s", repeat: true });
    expect(held).toBe(false); // the repeat was consumed, not passed on
    expect(close).not.toHaveBeenCalled();
    expect(model.openCard).not.toHaveBeenCalled();
  });

  it("consumes repeats of an uppercase S too", () => {
    const { model, close } = setup();
    const menu = screen.getByRole("menu");
    const held = fireEvent.keyDown(menu, { key: "S", repeat: true });
    expect(held).toBe(false);
    expect(close).not.toHaveBeenCalled();
    expect(model.openCard).not.toHaveBeenCalled();
  });

  it("leaves both spies untouched under Ctrl, Meta or Alt", () => {
    const { model, close } = setup();
    const menu = screen.getByRole("menu");
    for (const chord of [
      { key: "s", ctrlKey: true },
      { key: "s", metaKey: true },
      { key: "s", altKey: true },
    ] as const) {
      fireEvent.keyDown(menu, chord);
    }
    expect(close).not.toHaveBeenCalled();
    expect(model.openCard).not.toHaveBeenCalled();
  });

  it("opens once on the first plain press, then never again", () => {
    const { model, close, button } = setup();
    const menu = screen.getByRole("menu");
    fireEvent.keyDown(menu, { key: "s" });
    expect(close).toHaveBeenCalledTimes(1);
    expect(model.openCard).toHaveBeenCalledTimes(1);
    expect(model.openCard).toHaveBeenCalledWith(button);
    fireEvent.keyDown(menu, { key: "s", repeat: true });
    expect(close).toHaveBeenCalledTimes(1);
    expect(model.openCard).toHaveBeenCalledTimes(1);
  });
});
