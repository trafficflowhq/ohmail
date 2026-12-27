/** @vitest-environment jsdom */
/*
 * While a candidate is open the input method owns the keys: Enter with only keyCode 229 does not
 * add, and Escape with isComposing or only keyCode 229 closes nothing. A plain Enter and a plain
 * Escape still work.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EventCard, QuickAdd } from "@ohmail/ui/calendar";

afterEach(cleanup);

function candidateEnter(target: HTMLElement): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
    isComposing: false,
  });
  Object.defineProperty(event, "keyCode", { value: 229 });
  target.dispatchEvent(event);
  return event;
}

describe("a key of the candidate line", () => {
  it("Enter with only keyCode 229 in the line or a field neither cancels nor adds", () => {
    const add = vi.fn();
    render(
      <QuickAdd
        label="New"
        tone="neutral"
        line={{ value: "Train", label: "Line", placeholder: "Event" }}
        close={{ label: "Close" }}
        onAdd={add}
      >
        <input aria-label="Field" />
      </QuickAdd>,
    );
    const line = screen.getByRole("textbox", { name: "Line" });
    const field = screen.getByRole("textbox", { name: "Field" });
    for (const on of [line, field]) {
      const event = candidateEnter(on);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(add).not.toHaveBeenCalled();
  });

  it("a plain Enter in the line cancels the key and adds once", () => {
    const add = vi.fn();
    render(
      <QuickAdd
        label="New"
        tone="neutral"
        line={{ value: "Train", label: "Line", placeholder: "Event" }}
        close={{ label: "Close" }}
        onAdd={add}
      >
        <input aria-label="Field" />
      </QuickAdd>,
    );
    const line = screen.getByRole("textbox", { name: "Line" });
    fireEvent.keyDown(line, { key: "Enter" });
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("EventCard: a candidate Escape reaches no spy, a plain Escape reaches each once", () => {
    const onKeyDown = vi.fn();
    const close = vi.fn();
    render(
      <EventCard
        title="Train"
        tone={null}
        titleInput={{ label: "Title", value: "Train", readOnly: false, onChange: vi.fn() }}
        onKeyDown={onKeyDown}
        close={{ label: "Close", onPress: close }}
      />,
    );
    const title = screen.getByRole("textbox", { name: "Title" });

    const composing = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    title.dispatchEvent(composing);
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();

    const candidate = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    Object.defineProperty(candidate, "keyCode", { value: 229 });
    title.dispatchEvent(candidate);
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();

    fireEvent.keyDown(title, { key: "Escape" });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
