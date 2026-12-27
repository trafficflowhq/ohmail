/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaceMenu, type PlaceMenuModel } from "../../src/reader/actions/PlaceMenu.js";

/* The sender card line must announce the one key that opens it, and only the first press acts. */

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

describe("the place popover's sender card", () => {
  it("announce the key that opens the card and open it once on that key", () => {
    const { model, close, button } = setup();
    const cardItem = screen.getByRole("menuitem", { name: "Sender card" });
    expect(cardItem.getAttribute("aria-keyshortcuts")).toBe("s");
    const menu = screen.getByRole("menu");
    fireEvent.keyDown(menu, { key: "s" });
    expect(close).toHaveBeenCalledTimes(1);
    expect(model.openCard).toHaveBeenCalledTimes(1);
    expect(model.openCard).toHaveBeenCalledWith(button);
    expect(model.choose).not.toHaveBeenCalled();
  });

  it("keep the News key and ignore a repeated card key", () => {
    const { model, close } = setup();
    const news = screen.getByRole("menuitemradio", { name: "News" });
    expect(news.getAttribute("aria-keyshortcuts")).toBe("r");
    const menu = screen.getByRole("menu");
    fireEvent.keyDown(menu, { key: "s", repeat: true });
    expect(model.openCard).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });
});
