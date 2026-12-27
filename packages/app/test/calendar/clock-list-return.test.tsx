/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TimePicker } from "../../src/calendar/TimePicker.js";
import { DAY_CHOICES } from "../../src/calendar/time-picker-options.js";

function anchorInPage(): HTMLElement {
  const input = document.createElement("input");
  document.body.append(input);
  return input;
}

function picker(anchor: HTMLElement, value: string) {
  return (
    <TimePicker
      anchor={anchor}
      value={value}
      choices={DAY_CHOICES}
      label="From"
      onPick={vi.fn()}
      onClose={vi.fn()}
    />
  );
}

// jsdom does no scrolling, so keep what the list asked for and give fixed rows and viewport.
function mockListGeometry(): void {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(38);
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
    const siblings = this.parentElement ? Array.from(this.parentElement.children) : [];
    const at = siblings.indexOf(this);
    return at < 0 ? 0 : 38 * at;
  });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(266);
  let top = 0;
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) {
    top = value;
  });
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(() => top);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("the list returns to the selected time when the last digit restores it", () => {
  it("centers the picked row once the whole list is back", () => {
    mockListGeometry();
    const input = anchorInPage();
    const { rerender } = render(picker(input, "13:3"));
    const list = screen.getByRole("listbox");
    rerender(picker(input, "13:30"));
    expect(screen.getAllByRole("option")).toHaveLength(96);
    expect(screen.getByRole("option", { selected: true }).textContent).toBe("13:30");
    expect(list.scrollTop).toBe(1938);
  });

  it("keeps the next picked row centered as well", () => {
    mockListGeometry();
    const input = anchorInPage();
    const { rerender } = render(picker(input, "13:3"));
    const list = screen.getByRole("listbox");
    rerender(picker(input, "13:30"));
    rerender(picker(input, "13:45"));
    expect(list.scrollTop).toBe(1976);
  });
});
