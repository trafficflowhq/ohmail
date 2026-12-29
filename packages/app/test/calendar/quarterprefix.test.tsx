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

function quarters(hour: string): string[] {
  return ["00", "15", "30", "45"].map((minute) => `${hour}:${minute}`);
}

describe("the first digit of a meeting time picks its hour", () => {
  it("a single five keeps only the fives of the morning", () => {
    render(picker("5", vi.fn()));
    expect(shown()).toEqual(quarters("05"));
  });

  it("a single nine keeps only the nines of the morning", () => {
    render(picker("9", vi.fn()));
    expect(shown()).toEqual(quarters("09"));
  });

  it("a single one opens the one hour and every hour that starts with one", () => {
    const hours = ["01", ...Array.from({ length: 10 }, (_, i) => String(10 + i))];
    render(picker("1", vi.fn()));
    expect(shown()).toEqual(hours.flatMap(quarters));
  });

  it("two digits still keep the one hour they name", () => {
    render(picker("15", vi.fn()));
    expect(shown()).toEqual(quarters("15"));
  });
});
