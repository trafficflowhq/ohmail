/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Overlay } from "../../src/base/index.js";

afterEach(cleanup);

function renderFind() {
  const onClose = vi.fn();
  render(
    <Overlay open onClose={onClose} label="Find" className="oh-test">
      <input aria-label="Find" />
    </Overlay>,
  );
  return { line: screen.getByRole("textbox", { name: "Find" }), onClose };
}

describe("Escape over an open overlay while a composition is under way", () => {
  it("stays open when Escape carries isComposing", () => {
    const { line, onClose } = renderFind();
    // True means the browser default is allowed: the overlay did not take the key.
    expect(fireEvent.keyDown(line, { key: "Escape", isComposing: true })).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("stays open when Escape carries keyCode 229 alone", () => {
    const { line, onClose } = renderFind();
    expect(fireEvent.keyDown(line, { key: "Escape", keyCode: 229 })).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("still closes once on a plain Escape", () => {
    const { line, onClose } = renderFind();
    expect(fireEvent.keyDown(line, { key: "Escape" })).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
