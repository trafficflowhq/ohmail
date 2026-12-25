/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ContactDestinations } from "@ohmail/ui/mail";
import { cycleTab } from "../../src/base/Overlays/overlay-focus.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup() {
  const onChange = vi.fn();
  render(
    <div onKeyDown={(event) => cycleTab(event, event.currentTarget)}>
      <button type="button">Before</button>
      <ContactDestinations
        goes={{
          label: "Where",
          value: "b",
          places: ["a", "b", "c"].map((value) => ({ value, label: value })),
          onChange,
        }}
      />
      <button type="button">After</button>
    </div>,
  );
  const second = screen.getByRole("radio", { name: "b" });
  act(() => second.focus());
  return { onChange, second };
}

it("after an arrow left, Tab leaves toward the next stop, not back past the checked one", () => {
  const { onChange, second } = setup();
  expect(fireEvent.keyDown(second, { key: "ArrowLeft", cancelable: true })).toBe(false);
  const first = screen.getByRole("radio", { name: "a" });
  expect(document.activeElement).toBe(first);
  expect(fireEvent.keyDown(first, { key: "Tab", cancelable: true })).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "After" }));
  expect(onChange).not.toHaveBeenCalled();
});

it("after an arrow right, Shift+Tab leaves toward the stop before, and the checked one takes the keys back", () => {
  const { onChange, second } = setup();
  expect(fireEvent.keyDown(second, { key: "ArrowRight", cancelable: true })).toBe(false);
  const last = screen.getByRole("radio", { name: "c" });
  expect(fireEvent.keyDown(last, { key: "Tab", shiftKey: true, cancelable: true })).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Before" }));
  expect(onChange).not.toHaveBeenCalled();
  expect(second.getAttribute("aria-checked")).toBe("true");
  const radios = ["a", "b", "c"].map((value) => screen.getByRole("radio", { name: value }));
  expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0, -1]);
});
