/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ContactDestinations } from "@ohmail/ui/mail";

afterEach(cleanup);

const trio = [
  { value: "a", label: "A" },
  { value: "b", label: "B" },
  { value: "c", label: "C" },
];

function destinations(checked: string) {
  const onChange = vi.fn();
  /* The parent sees every key that escapes the group; nothing may escape a handled move. */
  const onKeyDown = vi.fn();
  render(
    <div onKeyDown={onKeyDown}>
      <ContactDestinations goes={{ label: "Where", value: checked, places: trio, onChange }} />
    </div>,
  );
  return {
    onChange,
    onKeyDown,
    first: screen.getByRole("radio", { name: "A" }),
    second: screen.getByRole("radio", { name: "B" }),
    third: screen.getByRole("radio", { name: "C" }),
  };
}

it("Home then End focus the outer places and claim both keys, leaving the choice", () => {
  const { onChange, onKeyDown, first, second, third } = destinations("b");
  second.focus();
  expect(fireEvent.keyDown(second, { key: "Home", cancelable: true })).toBe(false);
  expect(document.activeElement).toBe(first);
  expect(fireEvent.keyDown(first, { key: "End", cancelable: true })).toBe(false);
  expect(document.activeElement).toBe(third);
  expect(onKeyDown).not.toHaveBeenCalled();
  expect(second.getAttribute("aria-checked")).toBe("true");
  expect(onChange).not.toHaveBeenCalled();
});

it("an arrow from the last place wraps to the first, and Ctrl+End stays unclaimed", () => {
  const { onChange, first, third } = destinations("b");
  third.focus();
  expect(fireEvent.keyDown(third, { key: "ArrowDown", cancelable: true })).toBe(false);
  expect(document.activeElement).toBe(first);
  expect(onChange).not.toHaveBeenCalled();
  first.focus();
  expect(fireEvent.keyDown(first, { key: "End", ctrlKey: true, cancelable: true })).toBe(true);
  expect(document.activeElement).toBe(first);
  expect(onChange).not.toHaveBeenCalled();
});
