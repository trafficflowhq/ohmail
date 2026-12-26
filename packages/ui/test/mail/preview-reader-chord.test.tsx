/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickLook } from "../../src/mail/Reading/QuickLook.js";

afterEach(cleanup);

describe("QuickLook reader chord", () => {
  const mount = () => {
    const onClose = vi.fn();
    const onUp = vi.fn();
    const onDown = vi.fn();
    render(
      <QuickLook
        open
        label="Preview"
        name="Notes"
        facts="PDF"
        close={{ label: "Close" }}
        onClose={onClose}
        pages={{
          up: { label: "Page up", onPress: onUp },
          down: { label: "Page down", onPress: onDown },
        }}
      >
        Pages
      </QuickLook>,
    );
    const dialog = screen.getByRole("dialog", { name: "Preview" });
    return { dialog, onClose, onUp, onDown };
  };

  it("the reader chord leaves the file open", () => {
    const { dialog, onClose, onUp, onDown } = mount();
    // Ctrl+Alt is a screen reader chord: the handler steps aside, so the reader keeps it.
    expect(fireEvent.keyDown(dialog, { key: " ", ctrlKey: true, altKey: true })).toBe(true);
    expect(fireEvent.keyDown(dialog, { key: "ArrowDown", ctrlKey: true, altKey: true })).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(onUp).not.toHaveBeenCalled();
    expect(onDown).not.toHaveBeenCalled();
  });

  it("plain keys still walk the pages and close", () => {
    const { dialog, onClose, onDown } = mount();
    expect(fireEvent.keyDown(dialog, { key: "ArrowDown" })).toBe(false);
    expect(onDown).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(dialog, { key: " " })).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
