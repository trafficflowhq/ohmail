/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mailContextTrigger } from "../../src/base/index.js";

afterEach(cleanup);

/** The head as an expanded News card holds it: inside a focusable card with its own tabindex. */
function cardHeader(open: (at: unknown, opener: HTMLElement) => void) {
  return createElement(
    "div",
    { className: "st-item", tabIndex: 0, "data-stream-item": "cedar" },
    createElement(
      "header",
      { "aria-label": "Letter head", ...mailContextTrigger(open) },
      createElement("button", { type: "button" }, "Sender"),
      createElement("span", null, "Blank"),
      createElement("button", { type: "button", "aria-haspopup": "menu" }, "More"),
      createElement("input", { "aria-label": "Note" }),
    ),
  );
}

describe("a context click inside an expanded card", () => {
  it("passes the More button as opener, not the enclosing card", () => {
    const open = vi.fn<(at: unknown, opener: HTMLElement) => void>();
    render(cardHeader(open));
    const blank = screen.getByText("Blank");
    fireEvent.mouseDown(blank, { button: 2 });
    fireEvent.contextMenu(blank, { button: 2 });
    expect(open).toHaveBeenCalledTimes(1);
    const more = screen.getByRole("button", { name: "More" });
    expect(open.mock.calls[0]?.[1]).toBe(more);
    more.focus();
    expect(document.activeElement).toBe(more);
  });

  it("passes the clicked Sender button when the click lands on it", () => {
    const open = vi.fn<(at: unknown, opener: HTMLElement) => void>();
    render(cardHeader(open));
    const sender = screen.getByRole("button", { name: "Sender" });
    fireEvent.mouseDown(sender, { button: 2 });
    fireEvent.contextMenu(sender, { button: 2 });
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]?.[1]).toBe(sender);
  });
});
