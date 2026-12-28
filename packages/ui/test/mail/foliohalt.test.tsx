/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickLook } from "../../src/mail/index.js";

afterEach(cleanup);

const pdfPage = (page: number, step: (delta: number) => void) => (
  <QuickLook
    open
    label="Attachment preview"
    close={{ label: "Close" }}
    name="Harbour plan"
    facts="PDF · 84 KB"
    kind="pdf"
    pageCount={`${page} / 3`}
    pages={{
      up: { label: "Previous page", end: page === 1, onPress: () => step(-1) },
      down: { label: "Next page", end: page === 3, onPress: () => step(1) },
    }}
  >
    <p>the page</p>
  </QuickLook>
);

describe("the preview at the last page", () => {
  it("gives the dialog the keys when the last page disables the down button", () => {
    const step = vi.fn();
    const { rerender } = render(pdfPage(2, step));
    const down = screen.getByRole("button", { name: "Next page" });
    down.focus();
    rerender(pdfPage(3, step));
    const dialog = screen.getByRole("dialog", { name: "Attachment preview" });
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: "ArrowUp" });
    expect(step).toHaveBeenCalledTimes(1);
    expect(step).toHaveBeenCalledWith(-1);
  });

  it("leaves Close alone when the first page disables the up button", () => {
    const step = vi.fn();
    const { rerender } = render(pdfPage(2, step));
    const close = screen.getByRole("button", { name: "Close" });
    close.focus();
    rerender(pdfPage(1, step));
    expect(document.activeElement).toBe(close);
  });
});
