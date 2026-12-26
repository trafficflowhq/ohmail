/** @vitest-environment jsdom */
/*
 * An Escape while a candidate is open belongs to the keyboard, not the form: one with isComposing,
 * and one with only keyCode 229, leave the event uncancelled and close nothing. A plain Escape
 * still closes once and stops at quick add.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QuickAdd } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("quick add and an Escape mid-composition", () => {
  it("an Escape while a candidate is open leaves the key alone and closes nothing", () => {
    const close = vi.fn();
    render(
      <QuickAdd
        label="New"
        tone="neutral"
        line={{ value: "", label: "Line", placeholder: "Event" }}
        close={{ label: "Close", onPress: close }}
      >
        <input aria-label="Field" />
      </QuickAdd>,
    );
    const line = screen.getByRole("textbox", { name: "Line" });
    const composing = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    line.dispatchEvent(composing);
    expect(close).not.toHaveBeenCalled();
    expect(composing.defaultPrevented).toBe(false);

    const candidate = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    Object.defineProperty(candidate, "keyCode", { value: 229 });
    line.dispatchEvent(candidate);
    expect(close).not.toHaveBeenCalled();
    expect(candidate.defaultPrevented).toBe(false);
  });

  it("a plain Escape still closes once and stops at quick add", () => {
    const close = vi.fn();
    const wrapper = vi.fn();
    render(
      <div onKeyDown={wrapper}>
        <QuickAdd
          label="New"
          tone="neutral"
          line={{ value: "", label: "Line", placeholder: "Event" }}
          close={{ label: "Close", onPress: close }}
        >
          <input aria-label="Field" />
        </QuickAdd>
      </div>,
    );
    const line = screen.getByRole("textbox", { name: "Line" });
    wrapper.mockClear();
    fireEvent.keyDown(line, { key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);
    expect(wrapper).not.toHaveBeenCalled();
  });
});
