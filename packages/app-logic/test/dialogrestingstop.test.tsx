/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FocusFollows } from "../src/keys/focus-follows.js";

/**
 * A button in a page dialog becoming disabled removes no node, so no removal ever answers for
 * the focus left behind. The body observer also watches the disabled attribute, so the delayed
 * recovery still reaches the dialog — and a focus placed during the wait is kept, not stolen.
 */

function Surface() {
  return (
    <>
      <FocusFollows />
      <section role="dialog" aria-modal="true">
        <button type="button">first stop</button>
        <button type="button">second stop</button>
        <button type="button">third stop</button>
      </section>
    </>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function buttons(container: HTMLElement): HTMLButtonElement[] {
  return [...container.querySelectorAll<HTMLButtonElement>("button")];
}

it("focus lands back in the dialog when the focused button becomes disabled", async () => {
  const { container } = render(<Surface />);
  const [first, second] = buttons(container);
  first.focus();
  // A browser drops focus from a control it disables; jsdom does not, so model that here.
  first.blur();
  first.disabled = true;
  // Mutation delivery is one microtask turn; the recovery waits one task on top.
  await Promise.resolve();
  vi.runOnlyPendingTimers();
  expect(document.activeElement, "the recovery enters the dialog").toBe(second);
});

it("focus placed during the wait is kept, not stolen back", async () => {
  const { container } = render(<Surface />);
  const [first, , third] = buttons(container);
  first.focus();
  first.blur();
  first.disabled = true;
  await Promise.resolve();
  third.focus();
  vi.runOnlyPendingTimers();
  expect(document.activeElement, "a focus placed during the wait keeps its place").toBe(third);
});
