/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mailContextTrigger } from "../../src/base/index.js";

afterEach(cleanup);

function header(open: (at: unknown, opener: HTMLElement) => void, moreEnabled = true) {
  return createElement(
    "header",
    { "aria-label": "Letter head", ...mailContextTrigger(open) },
    createElement("button", { type: "button" }, "Sender"),
    createElement("span", null, "Blank"),
    createElement("button", { type: "button", "aria-haspopup": "menu", disabled: !moreEnabled }, "More"),
    createElement("input", { "aria-label": "Note" }),
  );
}

describe("a context click on plain header text", () => {
  it("passes the More button as opener when it carries the menu", () => {
    const open = vi.fn<(at: unknown, opener: HTMLElement) => void>();
    render(header(open));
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
    render(header(open));
    const sender = screen.getByRole("button", { name: "Sender" });
    fireEvent.mouseDown(sender, { button: 2 });
    fireEvent.contextMenu(sender, { button: 2 });
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]?.[1]).toBe(sender);
  });

  it("passes the first enabled button when the menu button is disabled", () => {
    const open = vi.fn<(at: unknown, opener: HTMLElement) => void>();
    render(header(open, false));
    const blank = screen.getByText("Blank");
    fireEvent.mouseDown(blank, { button: 2 });
    fireEvent.contextMenu(blank, { button: 2 });
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]?.[1]).toBe(screen.getByRole("button", { name: "Sender" }));
  });

  it("keeps the native menu for a field and calls nothing", () => {
    const open = vi.fn<(at: unknown, opener: HTMLElement) => void>();
    render(header(open));
    const note = screen.getByRole("textbox");
    fireEvent.mouseDown(note, { button: 2 });
    expect(fireEvent.contextMenu(note, { button: 2 })).toBe(true);
    expect(open).not.toHaveBeenCalled();
  });
});
