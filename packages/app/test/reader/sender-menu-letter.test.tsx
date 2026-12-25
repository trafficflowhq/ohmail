/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaceMenu, type PlaceMenuModel } from "../../src/reader/actions/PlaceMenu.js";

/*
 * The popover is already open when its items appear: the s that opened it is a prefix, not a shortcut of any
 * destination. Each item must announce only the single key that chooses it, and that key routes the sender.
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

describe("the place popover's destinations", () => {
  it("announce only the key that chooses them, not the opening prefix", () => {
    setup();
    const news = screen.getByRole("menuitemradio", { name: "News" });
    const ohbox = screen.getByRole("menuitemradio", { name: "Ohbox" });
    expect(news.getAttribute("aria-keyshortcuts")).toBe("r");
    expect(ohbox.getAttribute("aria-keyshortcuts")).toBe("o");
  });

  it("route the sender with the anchor when the key of a destination is pressed", () => {
    const { model, button } = setup();
    const menu = screen.getByRole("menu");
    fireEvent.keyDown(menu, { key: "r" });
    expect(model.choose).toHaveBeenCalledTimes(1);
    expect(model.choose).toHaveBeenCalledWith("reads", button);
    expect(model.openCard).not.toHaveBeenCalled();
  });
});
