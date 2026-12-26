/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useFocusFollows } from "../src/keys/focus-follows.js";

/**
 * While an input method is composing, Tab and Escape belong to it: the surface must hand both
 * keys to the composition instead of trapping Tab or closing on Escape.
 */

function Surface({ onEscape }: { onEscape: () => void }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useFocusFollows(ref, { enter: false, onEscape });
  return (
    <div ref={ref} role="dialog" aria-modal="true">
      <input aria-label="subject" />
      <button type="button">next</button>
    </div>
  );
}

afterEach(cleanup);

function open(): { close: () => void; input: HTMLInputElement; button: HTMLButtonElement } {
  const close = vi.fn();
  const { container } = render(<Surface onEscape={close} />);
  const input = container.querySelector("input")!;
  const button = container.querySelector("button")!;
  input.focus();
  return { close, input, button };
}

it.each([
  ["isComposing", { isComposing: true }],
  ["keyCode 229", { keyCode: 229 }],
])("hands a composing %s key to the input method", (_label, init) => {
  const { close, input } = open();
  expect(fireEvent.keyDown(input, { key: "Tab", ...init }), "the composing Tab is not prevented").toBe(true);
  expect(document.activeElement, "focus stays on the input").toBe(input);
  expect(fireEvent.keyDown(input, { key: "Escape", ...init }), "the composing Escape is not prevented").toBe(
    true,
  );
  expect(document.activeElement, "focus stays on the input").toBe(input);
  expect(close, "close is never called while composing").not.toHaveBeenCalled();
});

it("takes a plain Tab to the next stop and closes once on a plain Escape", () => {
  const { close, input, button } = open();
  expect(fireEvent.keyDown(input, { key: "Tab" }), "the trap prevents a plain Tab").toBe(false);
  expect(document.activeElement, "a plain Tab moves to the button").toBe(button);
  input.focus();
  expect(fireEvent.keyDown(input, { key: "Escape" }), "the surface prevents a plain Escape").toBe(false);
  expect(close, "a plain Escape closes once").toHaveBeenCalledTimes(1);
});
