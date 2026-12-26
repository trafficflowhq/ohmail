/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TimePicker } from "../../src/calendar/TimePicker.js";
import { DAY_CHOICES } from "../../src/calendar/time-picker-options.js";

function anchorInPage(): HTMLElement {
  const input = document.createElement("input");
  document.body.append(input);
  return input;
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function picker(input: string, onPick: (value: string) => void) {
  return (
    <TimePicker
      anchor={anchorInPage()}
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

describe("the time picker narrows a half-typed minute", () => {
  it.each([
    ["1:3", ["01:30"]],
    ["9:3", ["09:30"]],
  ])("offers only %s for %s", (input, times) => {
    render(picker(input, vi.fn()));
    expect(shown()).toEqual(times);
  });

  it("keeps the whole meridian time and picks it", () => {
    const onPick = vi.fn();
    render(picker("1:30 PM", onPick));
    expect(shown()).toEqual(["13:30"]);
    fireEvent.click(screen.getAllByRole("option")[0]!);
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith("13:30");
  });
});
