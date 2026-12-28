/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sheet } from "../../src/mail/Shell/Sheet.js";

afterEach(cleanup);

/** A reading sheet inside a stand-in for the frame: one bubbling onKeyDown outside the sheet. */
function draw(overflowX: "auto" | "scroll") {
  const outer = vi.fn();
  render(
    <div onKeyDown={outer}>
      <Sheet kind="reading">
        <div tabIndex={0} style={{ overflowX }}>
          a wide table
          <a href="#row">a link in it</a>
        </div>
      </Sheet>
    </div>,
  );
  const child = screen.getByText(/a wide table/);
  Object.defineProperty(child, "scrollWidth", { value: 900, configurable: true });
  Object.defineProperty(child, "clientWidth", { value: 340, configurable: true });
  Object.defineProperty(child, "scrollLeft", { value: 120, configurable: true });
  return { outer, child };
}

describe("a sideways-scrolling table in the reading sheet", () => {
  it("holds an unmodified left arrow inside a wide wrapper", () => {
    const { outer, child } = draw("auto");
    child.focus();
    // true = the press keeps its default (not prevented); the outer spy is the red part.
    expect(fireEvent.keyDown(child, { key: "ArrowLeft", cancelable: true })).toBe(true);
    expect(outer).not.toHaveBeenCalled();
  });

  it("holds an unmodified right arrow inside a scroll wrapper", () => {
    const { outer, child } = draw("scroll");
    child.focus();
    expect(fireEvent.keyDown(child, { key: "ArrowRight", cancelable: true })).toBe(true);
    expect(outer).not.toHaveBeenCalled();
  });

  it("holds the arrow at the table's edge, and from a link inside the table", () => {
    const { outer, child } = draw("auto");
    Object.defineProperty(child, "scrollLeft", { value: 0, configurable: true });
    fireEvent.keyDown(child, { key: "ArrowLeft" });
    fireEvent.keyDown(screen.getByRole("link", { name: "a link in it" }), { key: "ArrowLeft" });
    expect(outer).not.toHaveBeenCalled();
  });

  it("lets Escape and an arrow on a table that fits reach the frame", () => {
    const { outer, child } = draw("auto");
    expect(fireEvent.keyDown(child, { key: "Escape", cancelable: true })).toBe(true);
    expect(outer).toHaveBeenCalledTimes(1);
    Object.defineProperty(child, "scrollWidth", { value: 340, configurable: true });
    expect(fireEvent.keyDown(child, { key: "ArrowLeft", cancelable: true })).toBe(true);
    expect(outer).toHaveBeenCalledTimes(2);
  });
});
