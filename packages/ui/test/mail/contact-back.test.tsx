/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ContactDestinations } from "@ohmail/ui/mail";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup() {
  const onChange = vi.fn();
  render(
    <ContactDestinations
      goes={{
        label: "Where",
        value: "a",
        places: ["a", "b", "c"].map((value) => ({ value, label: value })),
        onChange,
      }}
    />,
  );
  const first = screen.getByRole("radio", { name: "a" });
  first.focus();
  return { onChange, first };
}

it("leaves the destination alone on alt plus a horizontal arrow", () => {
  const { onChange, first } = setup();
  expect(fireEvent.keyDown(first, { key: "ArrowLeft", altKey: true, cancelable: true })).toBe(true);
  expect(document.activeElement).toBe(first);
  expect(onChange).not.toHaveBeenCalled();

  expect(fireEvent.keyDown(first, { key: "ArrowRight", altKey: true, cancelable: true })).toBe(true);
  expect(document.activeElement).toBe(first);
  expect(onChange).not.toHaveBeenCalled();
});

it("still walks the destinations on a plain arrow, and never changes the choice", () => {
  const { onChange, first } = setup();
  expect(fireEvent.keyDown(first, { key: "ArrowLeft", cancelable: true })).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole("radio", { name: "c" }));
  expect(onChange).not.toHaveBeenCalled();

  expect(
    fireEvent.keyDown(screen.getByRole("radio", { name: "c" }), {
      key: "ArrowRight",
      cancelable: true,
    }),
  ).toBe(false);
  expect(document.activeElement).toBe(first);
  expect(onChange).not.toHaveBeenCalled();
});
