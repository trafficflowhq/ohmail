/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sheet, TextNotKept } from "../../src/mail/index.js";

afterEach(cleanup);

/** One reading column that goes from the kept notice with its act to the loaded line. */
function reading(state: "kept" | "loaded", onPress: () => void, sibling?: ReactElement) {
  return (
    <Sheet kind="reading">
      {sibling}
      {state === "kept" ? (
        <TextNotKept kind="kept" label="On server" act={{ label: "Load", onPress }} />
      ) : (
        <TextNotKept kind="loaded" line="Loaded" />
      )}
    </Sheet>
  );
}

describe("the load act of the kept notice in a reading column", () => {
  it("keeps the keyboard in the letter when the loaded line replaces the act", () => {
    const load = vi.fn();
    const { rerender } = render(reading("kept", load));
    const button = screen.getByRole("button", { name: "Load" });
    button.focus();
    fireEvent.click(button);
    expect(load).toHaveBeenCalledTimes(1);
    rerender(reading("loaded", load));
    const scroller = document.querySelector("[data-reading-scroll]");
    expect(scroller).not.toBeNull();
    expect(document.activeElement).toBe(scroller);
  });

  it("leaves the keys where they are when the keyboard has moved on", () => {
    const load = vi.fn();
    const sibling = <button>Elsewhere</button>;
    const { rerender } = render(reading("kept", load, sibling));
    const moved = screen.getByRole("button", { name: "Elsewhere" });
    moved.focus();
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    expect(load).toHaveBeenCalledTimes(1);
    rerender(reading("loaded", load, sibling));
    expect(document.activeElement).toBe(moved);
  });
});
