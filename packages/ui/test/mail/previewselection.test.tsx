/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickLook } from "../../src/mail/Reading/QuickLook.js";

afterEach(cleanup);

describe("QuickLook text preview selection", () => {
  it("shift-chords go to the browser so words can be selected", () => {
    const onClose = vi.fn();
    const onNext = vi.fn();
    render(
      <QuickLook
        open
        label="Preview"
        name="Notes"
        facts="Text"
        kind="text"
        close={{ label: "Close" }}
        onClose={onClose}
        next={{ label: "Next", onPress: onNext }}
      >
        Words
      </QuickLook>,
    );
    const dialog = screen.getByRole("dialog", { name: "Preview" });
    // Shift held: the chord stays with the browser, the preview keeps its place.
    expect(fireEvent.keyDown(dialog, { key: "ArrowRight", shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(dialog, { key: " ", shiftKey: true })).toBe(true);
    expect(onNext).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a plain arrow still walks to the next file", () => {
    const onClose = vi.fn();
    const onNext = vi.fn();
    render(
      <QuickLook
        open
        label="Preview"
        name="Notes"
        facts="Text"
        kind="text"
        close={{ label: "Close" }}
        onClose={onClose}
        next={{ label: "Next", onPress: onNext }}
      >
        Words
      </QuickLook>,
    );
    const dialog = screen.getByRole("dialog", { name: "Preview" });
    expect(fireEvent.keyDown(dialog, { key: "ArrowRight" })).toBe(false);
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });
});
