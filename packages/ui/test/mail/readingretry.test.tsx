/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sheet, TextNotKept } from "../../src/mail/index.js";

afterEach(cleanup);

/** One reading column holding a status of the text: refused with a way on, or the fine loading line. */
function reading(state: "refused" | "fine", onPress: () => void, sibling?: ReactElement) {
  return (
    <Sheet kind="reading">
      {sibling}
      {state === "refused" ? (
        <TextNotKept kind="refused" warn="Failed" way={{ label: "Try again", onPress }} />
      ) : (
        <TextNotKept kind="fine" line="Loading" live loading />
      )}
    </Sheet>
  );
}

describe("the way on of a refusal in a reading column", () => {
  it("keeps the keyboard in the letter when trying again gives way to loading", () => {
    const retry = vi.fn();
    const { rerender } = render(reading("refused", retry));
    const again = screen.getByRole("button", { name: "Try again" });
    again.focus();
    fireEvent.click(again);
    expect(retry).toHaveBeenCalledTimes(1);
    rerender(reading("fine", retry));
    const scroller = document.querySelector("[data-reading-scroll]");
    expect(scroller).not.toBeNull();
    expect(document.activeElement).toBe(scroller);
  });

  it("leaves the keys where they are when the keyboard has moved on", () => {
    const retry = vi.fn();
    const sibling = <button>Elsewhere</button>;
    const { rerender } = render(reading("refused", retry, sibling));
    const moved = screen.getByRole("button", { name: "Elsewhere" });
    moved.focus();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
    rerender(reading("fine", retry, sibling));
    expect(document.activeElement).toBe(moved);
  });
});
