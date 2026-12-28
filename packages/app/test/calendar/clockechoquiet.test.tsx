/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TimePicker } from "../../src/calendar/TimePicker.js";
import type { TimeChoice } from "../../src/calendar/time-picker-options.js";

const choices: readonly TimeChoice[] = [
  { minutes: 540, label: "09:00" },
  { minutes: 555, label: "09:15" },
];

function anchorInPage(): HTMLElement {
  const input = document.createElement("input");
  document.body.append(input);
  return input;
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("a typed time with nothing to offer", () => {
  it("keeps the echo as plain text and drops the empty list roles", () => {
    const anchor = anchorInPage();
    render(
      <TimePicker
        anchor={anchor}
        value="0907"
        choices={choices}
        label="From"
        onPick={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByRole("dialog", { name: "From" })).toBeTruthy();
    expect(screen.getByText("0907")).toBeTruthy();
    expect(screen.queryAllByRole("listbox")).toHaveLength(0);
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });

  it("names its list only once a real choice appears", () => {
    const anchor = anchorInPage();
    const onPick = vi.fn();
    const world = (value: string) => (
      <TimePicker
        anchor={anchor}
        value={value}
        choices={choices}
        label="From"
        onPick={onPick}
        onClose={vi.fn()}
      />
    );
    const { rerender } = render(world("0907"));
    anchor.focus();
    rerender(world("09:1"));
    expect(document.activeElement).toBe(anchor);
    expect(screen.getAllByRole("option")).toHaveLength(1);
    const list = screen.getByRole("listbox", { name: "From" });
    const option = screen.getByRole("option", { name: "09:15" });
    expect(option.closest('[role="listbox"]')).toBe(list);
    expect(onPick).not.toHaveBeenCalled();
  });
});
