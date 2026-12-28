/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TimePicker } from "../../src/calendar/TimePicker.js";
import { DAY_CHOICES } from "../../src/calendar/time-picker-options.js";

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function picker(input: string, onPick: (value: string) => void) {
  const anchor = document.createElement("input");
  document.body.append(anchor);
  return (
    <TimePicker
      anchor={anchor}
      value={input}
      choices={DAY_CHOICES}
      label="From"
      onPick={onPick}
      onClose={vi.fn()}
    />
  );
}

function shown(): string[] {
  return screen.getAllByRole("option").map((node) => node.textContent);
}

describe("two digits narrow to one hour of the quarter dial", () => {
  it.each([
    ["15", ["15:00", "15:15", "15:30", "15:45"]],
    ["00", ["00:00", "00:15", "00:30", "00:45"]],
    ["15:3", ["15:30"]],
  ])("offers only %s for %s", (input, times) => {
    render(picker(input, vi.fn()));
    expect(shown()).toEqual(times);
  });
});
