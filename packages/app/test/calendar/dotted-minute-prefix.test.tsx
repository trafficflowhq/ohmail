/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TimePicker } from "../../src/calendar/TimePicker.js";
import { DAY_CHOICES, parseTimeInput } from "../../src/calendar/time-picker-options.js";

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
  return screen.queryAllByRole("option").map((node) => node.textContent);
}

describe("dotted minutes narrow the picker while typing", () => {
  it("offers the partial hour only", () => {
    render(picker("09.3", vi.fn()));
    expect(shown()).toEqual(["09:30"]);
  });

  it("narrows a one-digit hour with a dotted minute", () => {
    render(picker("1.3", vi.fn()));
    expect(shown()).toEqual(["01:30"]);
  });

  it("does not parse the dotted prefix as a whole time", () => {
    expect(parseTimeInput("09.3")).toBeNull();
    expect(parseTimeInput("1.3")).toBeNull();
  });

  it("still parses a whole dotted time", () => {
    expect(parseTimeInput("09.30")).toBe(570);
  });
});
