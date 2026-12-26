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

describe("the time picker with a dotted meridian", () => {
  it.each([
    ["1:30 p.m.", "13:30"],
    ["12 a.m.", "00:00"],
  ])("offers only %s", (input, text) => {
    const onPick = vi.fn();
    render(picker(input, onPick));
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]?.textContent).toBe(text);
    expect(options[0]?.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(options[0]!);
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(text);
  });

  it("still picks the single time for an undotted meridian", () => {
    const onPick = vi.fn();
    render(picker("1:30 PM", onPick));
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]?.textContent).toBe("13:30");
    expect(options[0]?.getAttribute("aria-selected")).toBe("true");
  });
});
