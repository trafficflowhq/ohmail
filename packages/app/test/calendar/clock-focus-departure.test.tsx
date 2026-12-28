/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TimePicker } from "../../src/calendar/TimePicker.js";
import type { TimeChoice } from "../../src/calendar/time-picker-options.js";

const choices: TimeChoice[] = [{ minutes: 540, label: "09:00" }];

function makePicker(onClose: () => void, anchor: HTMLElement) {
  render(
    <TimePicker
      anchor={anchor}
      value="09:00"
      choices={choices}
      label="From"
      onPick={vi.fn()}
      onClose={onClose}
    />,
  );
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("focus moving away from the clock choices", () => {
  it("closes once when focus moves to an outside button without any mouse or key", () => {
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    const onClose = vi.fn();
    const onPick = vi.fn();
    render(
      <TimePicker
        anchor={input}
        value="09:00"
        choices={choices}
        label="From"
        onPick={onPick}
        onClose={onClose}
      />,
    );
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onPick).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button);
    input.remove();
    button.remove();
  });

  it("waits for a real dismissal: inside focus does not close, a press-then-focus closes only once", () => {
    const input = document.createElement("input");
    document.body.append(input);
    const onClose = vi.fn();
    makePicker(onClose, input);
    const option = document.querySelector<HTMLElement>('[role="option"]');
    const outside = document.createElement("button");
    document.body.append(outside);
    option!.focus();
    input.focus();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(outside);
    outside.focus();
    expect(onClose).toHaveBeenCalledTimes(1);
    input.remove();
    outside.remove();
  });
});
