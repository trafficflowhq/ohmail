/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Overlay } from "../../src/base/index.js";

afterEach(cleanup);

function panel(label: string, onClose: () => void, onField: () => void) {
  return (
    <Overlay open onClose={onClose} label={label} className="oh-test">
      <input
        aria-label={label}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onField();
          }
        }}
      />
    </Overlay>
  );
}

describe("Escape with a lower field under the top menu", () => {
  it("closes the upper layer instead of clearing the field beneath it", () => {
    const [lowerClose, upperClose, lowerField, upperField] = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
    render(
      <>
        {panel("Lower", lowerClose, lowerField)}
        {panel("Upper", upperClose, upperField)}
      </>,
    );
    const taken = fireEvent.keyDown(screen.getByRole("textbox", { name: "Lower" }), {
      key: "Escape",
    });
    expect(taken).toBe(false);
    expect(upperClose).toHaveBeenCalledTimes(1);
    expect(lowerClose).not.toHaveBeenCalled();
    expect(lowerField).not.toHaveBeenCalled();
    expect(upperField).not.toHaveBeenCalled();
  });

  it("leaves a fresh Escape in the top layer's own field and closes nothing", () => {
    const [lowerClose, upperClose, lowerField, upperField] = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
    render(
      <>
        {panel("Lower", lowerClose, lowerField)}
        {panel("Upper", upperClose, upperField)}
      </>,
    );
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Upper" }), { key: "Escape" });
    expect(upperField).toHaveBeenCalledTimes(1);
    expect(lowerField).not.toHaveBeenCalled();
    expect(upperClose).not.toHaveBeenCalled();
    expect(lowerClose).not.toHaveBeenCalled();
  });
});
