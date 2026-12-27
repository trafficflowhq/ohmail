/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickLook } from "../../src/mail/index.js";

afterEach(cleanup);

const look = {
  open: true,
  label: "Attachment preview",
  close: { label: "Close" },
};

const pdf = (next: () => void) => (
  <QuickLook
    {...look}
    name="Harbour plan"
    facts="PDF · 84 KB"
    kind="pdf"
    pageCount="1 / 2"
    next={{ label: "Next file", onPress: next }}
    pages={{
      up: { label: "Previous page", end: false, onPress: () => {} },
      down: { label: "Next page", end: false, onPress: () => {} },
    }}
  >
    <p>the first page</p>
  </QuickLook>
);

const photo = (next: () => void) => (
  <QuickLook
    {...look}
    name="Harbour photo"
    facts="PNG · 210 KB"
    kind="image"
    next={{ label: "Next file", onPress: next }}
  >
    <img alt="Harbour photo" />
  </QuickLook>
);

describe("the preview when the pager goes away", () => {
  it("moves the keys to the dialog when the page buttons go away under a file arrow", () => {
    const next = vi.fn();
    const { rerender } = render(pdf(next));
    const pageButton = screen.getByRole("button", { name: "Next page" });
    pageButton.focus();
    fireEvent.keyDown(pageButton, { key: "ArrowRight" });
    expect(next).toHaveBeenCalledTimes(1);
    rerender(photo(next));
    const dialog = screen.getByRole("dialog", { name: "Attachment preview" });
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(next).toHaveBeenCalledTimes(2);
  });

  it("leaves Close alone when the photo takes the pager away", () => {
    const next = vi.fn();
    const { rerender } = render(pdf(next));
    const close = screen.getByRole("button", { name: "Close" });
    close.focus();
    fireEvent.keyDown(close, { key: "ArrowRight" });
    expect(next).toHaveBeenCalledTimes(1);
    rerender(photo(next));
    expect(document.activeElement).toBe(close);
  });
});
