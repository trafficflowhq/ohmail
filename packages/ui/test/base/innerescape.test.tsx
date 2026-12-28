/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Overlay } from "../../src/base/Overlays/Overlay.js";

afterEach(cleanup);

function renderFind() {
  const onClose = vi.fn();
  const onKey = vi.fn(() => false);
  render(
    <Overlay open onClose={onClose} onKey={onKey} label="Find" className="oh-test">
      <input
        aria-label="Find"
        onKeyDown={(e) => {
          if (e.key === "Escape") e.preventDefault();
        }}
      />
    </Overlay>,
  );
  return { line: screen.getByRole("textbox", { name: "Find" }), onClose, onKey };
}

describe("Escape a field already handled", () => {
  it("stays open and skips the overlay's own key handler when the field took Escape", () => {
    const { line, onClose, onKey } = renderFind();
    fireEvent.keyDown(line, { key: "Escape" });
    expect(onKey).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("ignores a cancelled Escape on the page, then closes once on a fresh one", () => {
    const { onClose } = renderFind();
    const pressed = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    pressed.preventDefault();
    document.body.dispatchEvent(pressed);
    expect(onClose).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
