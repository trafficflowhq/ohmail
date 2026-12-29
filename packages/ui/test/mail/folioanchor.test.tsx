/** @vitest-environment jsdom */
import type { ReactElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileNotArrived } from "../../src/mail/Reading/FileNotArrived.js";

afterEach(cleanup);

/** The letter around a tile: one scroller that can hold the keys, one neighbour button beside the tile. */
function frame(tile: ReactElement) {
  return (
    <div data-reading-scroll tabIndex={-1}>
      <button type="button">Neighbour</button>
      {tile}
    </div>
  );
}

describe("after a failed fetch, the keys stay in the letter", () => {
  it("when the retry button goes away mid-try, the reading scroller takes the keys", () => {
    const onPress = vi.fn();
    const { rerender } = render(
      frame(
        <FileNotArrived
          kind="PDF"
          name="agenda.pdf"
          state="failed"
          line="Not available"
          way={{ label: "Try again", onPress }}
        />,
      ),
    );
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    retry.click();
    expect(onPress).toHaveBeenCalledTimes(1);
    rerender(frame(<FileNotArrived kind="PDF" name="agenda.pdf" state="fetching" line="Loading" />));
    expect(document.activeElement).toBe(document.querySelector("[data-reading-scroll]"));
  });

  it("when the keys have moved on already, the button that holds them is left alone", () => {
    const { rerender } = render(
      frame(
        <FileNotArrived
          kind="PDF"
          name="agenda.pdf"
          state="failed"
          line="Not available"
          way={{ label: "Try again", onPress: vi.fn() }}
        />,
      ),
    );
    screen.getByRole("button", { name: "Neighbour" }).focus();
    rerender(frame(<FileNotArrived kind="PDF" name="agenda.pdf" state="fetching" line="Loading" />));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Neighbour" }));
  });
});
