/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it } from "vitest";
import { useFocusFollows } from "../src/keys/focus-follows.js";

/**
 * Tab stays inside the innermost open panel: with a trap nested inside a trap, the outer handler
 * must not take the same key a second time and pull focus back out of the inner surface.
 */

function Surface({ innerTrap }: { innerTrap: boolean }) {
  const outerRef = useRef<HTMLElement | null>(null);
  const innerRef = useRef<HTMLElement | null>(null);
  useFocusFollows(outerRef, { trap: true, enter: false });
  useFocusFollows(innerRef, { trap: innerTrap, enter: false });
  return (
    <section ref={outerRef}>
      <button type="button">outer stop</button>
      <div ref={innerRef}>
        <button type="button">inner first</button>
        <button type="button">inner second</button>
      </div>
    </section>
  );
}

afterEach(cleanup);

function press(key: string, at: HTMLElement, shiftKey = false): void {
  at.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
}

it("keeps Tab and Shift+Tab inside the inner surface when both surfaces trap", () => {
  const { container } = render(<Surface innerTrap />);
  const buttons = [...container.querySelectorAll<HTMLButtonElement>("button")];
  const [outer, first, second] = buttons;
  first.focus();
  press("Tab", first);
  expect(document.activeElement, "Tab from the inner first stop lands on the inner second").toBe(second);
  press("Tab", second);
  expect(document.activeElement, "Tab at the inner last stop wraps to the inner first").toBe(first);
  press("Tab", first, true);
  expect(document.activeElement, "Shift+Tab from the inner first wraps to the inner second").toBe(second);
});

it("lets Tab wrap from an untrapped inner surface to the outer trap's first stop", () => {
  const { container } = render(<Surface innerTrap={false} />);
  const [outer, , second] = [...container.querySelectorAll<HTMLButtonElement>("button")];
  second.focus();
  press("Tab", second);
  expect(document.activeElement, "the outer trap owns the key and wraps to its first stop").toBe(outer);
});

it("leaves a Tab that was already prevented where focus stands", () => {
  const { container } = render(<Surface innerTrap />);
  const [outer] = [...container.querySelectorAll<HTMLButtonElement>("button")];
  const cancel = (e: KeyboardEvent): void => e.preventDefault();
  document.addEventListener("keydown", cancel, true);
  outer.focus();
  press("Tab", outer);
  document.removeEventListener("keydown", cancel, true);
  expect(document.activeElement, "a Tab someone else already took is not moved again").toBe(outer);
});
