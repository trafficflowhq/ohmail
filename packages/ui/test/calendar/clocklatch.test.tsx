/** @vitest-environment jsdom */
/*
 * A held Enter inside quick add must not add a second event: the open picker takes the first
 * Enter with preventDefault and stopPropagation, and every repeat of it is swallowed by quick
 * add too. Only a fresh Enter on that input adds.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QuickAdd } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("quick add while an open picker holds the first Enter", () => {
  it("a held Enter after the picker's first press adds nothing", () => {
    const add = vi.fn();
    let taken = false;
    render(
      <QuickAdd
        label="New"
        tone="neutral"
        line={{ value: "", label: "Line", placeholder: "Event" }}
        close={{ label: "Close" }}
        onAdd={add}
      >
        <input
          aria-label="Time"
          onKeyDown={(event) => {
            // The open picker takes the first Enter; later ones it leaves alone.
            if (event.key === "Enter" && !taken) {
              taken = true;
              event.preventDefault();
              event.stopPropagation();
            }
          }}
        />
      </QuickAdd>,
    );
    const time = screen.getByRole("textbox", { name: "Time" });
    const first = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    expect(time.dispatchEvent(first)).toBe(false);
    const held = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      repeat: true,
    });
    expect(time.dispatchEvent(held)).toBe(false);
    expect(add).not.toHaveBeenCalled();
  });

  it("a fresh Enter on the same input still adds once", () => {
    const add = vi.fn();
    render(
      <QuickAdd
        label="New"
        tone="neutral"
        line={{ value: "", label: "Line", placeholder: "Event" }}
        close={{ label: "Close" }}
        onAdd={add}
      >
        <input aria-label="Time" />
      </QuickAdd>,
    );
    const time = screen.getByRole("textbox", { name: "Time" });
    const fresh = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    expect(time.dispatchEvent(fresh)).toBe(false);
    expect(add).toHaveBeenCalledTimes(1);
  });
});
