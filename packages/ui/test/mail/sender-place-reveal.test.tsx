/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ContactDestinations } from "@ohmail/ui/mail";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup(checked: string) {
  const onChange = vi.fn();
  render(
    <ContactDestinations
      goes={{
        label: "Where",
        value: checked,
        places: ["a", "b", "c", "d"].map((value) => ({ value, label: value })),
        onChange,
      }}
    />,
  );
  const first = screen.getByRole("radio", { name: "a" });
  act(() => first.focus());
  return { onChange, first };
}

it("ArrowLeft from the first place wraps to the last and lets the browser reveal it", () => {
  const { onChange, first } = setup("a");
  const last = screen.getByRole("radio", { name: "d" });
  const focusSpy = vi.spyOn(last, "focus");
  expect(fireEvent.keyDown(first, { key: "ArrowLeft", cancelable: true })).toBe(false);
  expect(focusSpy).toHaveBeenCalledWith();
  expect(document.activeElement).toBe(last);
  expect(first.getAttribute("aria-checked")).toBe("true");
  expect(onChange).not.toHaveBeenCalled();
});

it("Alt plus ArrowLeft stays with the browser and leaves the place alone", () => {
  const { onChange, first } = setup("a");
  expect(fireEvent.keyDown(first, { key: "ArrowLeft", altKey: true, cancelable: true })).toBe(true);
  expect(document.activeElement).toBe(first);
  expect(onChange).not.toHaveBeenCalled();
});
