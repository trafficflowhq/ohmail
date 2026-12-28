/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickLook } from "../../src/mail/Reading/QuickLook.js";

afterEach(cleanup);

describe("QuickLook gallery voice", () => {
  it("the name and facts stay in one polite region across file steps", () => {
    const onClose = vi.fn();
    const onPrev = vi.fn();
    const onNext = vi.fn();
    const view = (name: string, facts: string) => (
      <QuickLook
        open
        label="Preview"
        name={name}
        facts={facts}
        kind="image"
        close={{ label: "Close" }}
        onClose={onClose}
        prev={{ label: "Previous", onPress: onPrev }}
        next={{ label: "Next", onPress: onNext }}
      >
        Picture
      </QuickLook>
    );
    const { rerender } = render(view("1.png", "PNG · 1 of 2"));
    const nextButton = screen.getByRole("button", { name: "Next" });
    nextButton.focus();
    fireEvent.keyDown(nextButton, { key: "ArrowRight" });
    expect(onNext).toHaveBeenCalledTimes(1);
    const nameBefore = screen.getByText("1.png");
    const factsBefore = screen.getByText("PNG · 1 of 2");
    const liveBefore = nameBefore.closest('[aria-live="polite"]');
    expect(liveBefore).toBeTruthy();
    expect(liveBefore?.getAttribute("aria-atomic")).toBe("true");
    expect(liveBefore).toBe(factsBefore.closest('[aria-live="polite"]'));
    rerender(view("2.png", "PNG · 2 of 2"));
    const liveAfter = screen.getByText("2.png").closest('[aria-live="polite"]');
    // Same element between files: the update is spoken, not re-announced wholesale.
    expect(liveAfter).toBe(liveBefore);
    expect(liveAfter).toBe(screen.getByText("PNG · 2 of 2").closest('[aria-live="polite"]'));
    // The controls stay outside the live region.
    expect(liveAfter?.textContent).not.toContain("Close");
    expect(liveAfter?.querySelector("button")).toBeNull();
  });

  it("no arrows leave the name silent, and only the page stays a status", () => {
    const view = (name: string, facts: string) => (
      <QuickLook
        open
        label="Preview"
        name={name}
        facts={facts}
        kind="pdf"
        close={{ label: "Close" }}
        onClose={vi.fn()}
        pageCount="Page 1 of 2"
      >
        Words
      </QuickLook>
    );
    const { rerender } = render(view("1.png", "PNG"));
    expect(screen.getByText("1.png").closest('[aria-live="polite"]')).toBeNull();
    rerender(view("1.png", "PNG"));
    const name = screen.getByText("1.png");
    expect(name.closest("[aria-live]")).toBeNull();
    expect(name.closest('[role="status"]')).toBeNull();
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Page 1 of 2");
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(1);
  });
});
