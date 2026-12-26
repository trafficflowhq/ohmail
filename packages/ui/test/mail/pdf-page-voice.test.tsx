/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickLook } from "../../src/mail/Reading/QuickLook.js";

afterEach(cleanup);

describe("QuickLook page voice", () => {
  it("the page count stays a single live region across page turns", () => {
    const onClose = vi.fn();
    const onUp = vi.fn();
    const onDown = vi.fn();
    const pages = {
      up: { label: "Up", onPress: onUp },
      down: { label: "Down", onPress: onDown },
    };
    const view = (pageCount: string) => (
      <QuickLook
        open
        label="Preview"
        name="Notes"
        facts="PDF"
        kind="pdf"
        close={{ label: "Close" }}
        onClose={onClose}
        pageCount={pageCount}
        pages={pages}
      >
        Words
      </QuickLook>
    );
    const { rerender } = render(view("Page 1 of 3"));
    const dialog = screen.getByRole("dialog", { name: "Preview" });
    fireEvent.keyDown(dialog, { key: "ArrowDown" });
    expect(onDown).toHaveBeenCalledTimes(1);
    const before = screen.getByRole("status");
    expect(before.getAttribute("aria-atomic")).toBe("true");
    rerender(view("Page 2 of 3"));
    const after = screen.getByRole("status");
    // Same element between page numbers: the update is spoken, not re-announced wholesale.
    expect(after).toBe(before);
    expect(after.textContent).toBe("Page 2 of 3");
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(1);
    // The tools, the name and the facts stay outside the live region.
    expect(after.textContent).not.toContain("Notes");
    expect(after.textContent).not.toContain("PDF");
  });

  it("no count leaves no status, and Close still works", () => {
    const onClose = vi.fn();
    const pages = {
      up: { label: "Up", onPress: vi.fn() },
      down: { label: "Down", onPress: vi.fn() },
    };
    const view = (withCount: boolean) => (
      <QuickLook
        open
        label="Preview"
        name="Notes"
        facts="PDF"
        kind="pdf"
        close={{ label: "Close" }}
        onClose={onClose}
        pageCount={withCount ? "Page 1 of 3" : undefined}
        pages={withCount ? pages : undefined}
      >
        Words
      </QuickLook>
    );
    const { rerender } = render(view(true));
    expect(screen.getByRole("status")).toBeTruthy();
    rerender(view(false));
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
