/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickLook } from "../../src/mail/Reading/QuickLook.js";

afterEach(cleanup);

describe("QuickLook arrows", () => {
  it("alt-arrows go to the browser, plain arrows walk the files", () => {
    const onClose = vi.fn();
    const onPrev = vi.fn();
    const onNext = vi.fn();
    render(
      <QuickLook
        open
        label="Preview"
        name="Notes"
        facts="Text"
        close={{ label: "Close" }}
        onClose={onClose}
        prev={{ label: "Previous", onPress: onPrev }}
        next={{ label: "Next", onPress: onNext }}
      >
        Words
      </QuickLook>,
    );
    const dialog = screen.getByRole("dialog", { name: "Preview" });
    // Alt+arrow: the handler steps aside, so the event is not taken and the browser keeps it.
    expect(fireEvent.keyDown(dialog, { key: "ArrowLeft", altKey: true })).toBe(true);
    expect(fireEvent.keyDown(dialog, { key: "ArrowRight", altKey: true })).toBe(true);
    expect(onPrev).not.toHaveBeenCalled();
    expect(onNext).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(dialog, { key: "ArrowLeft" })).toBe(false);
    expect(onPrev).toHaveBeenCalledTimes(1);
    expect(fireEvent.keyDown(dialog, { key: "ArrowRight" })).toBe(false);
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });
});
