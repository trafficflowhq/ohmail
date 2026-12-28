/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { FocusFollows } from "../src/keys/focus-follows.js";

/**
 * Tab at the page root under a page modal: forward Tab still enters at the first stop, but
 * Shift+Tab enters at the LAST stop — as in a browser, where the browser walks backwards from
 * where focus was lost. A composing Tab belongs to the input method and is left entirely alone.
 */

function Surface({ allDisabled }: { allDisabled: boolean }) {
  return (
    <>
      <FocusFollows />
      <section role="dialog" aria-modal="true">
        <button type="button" disabled={allDisabled}>
          first stop
        </button>
        <button type="button" disabled={allDisabled}>
          second stop
        </button>
        <button type="button" disabled>
          disabled third
        </button>
      </section>
    </>
  );
}

afterEach(cleanup);

function pressFromBody(key: string, init?: KeyboardEventInit): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  document.body.dispatchEvent(e);
  return e;
}

function buttons(container: HTMLElement): HTMLButtonElement[] {
  return [...container.querySelectorAll<HTMLButtonElement>("button")];
}

it("backward entry from the page root lands on the dialog's last stop, forward on its first", () => {
  const { container } = render(<Surface allDisabled={false} />);
  const [first, second] = buttons(container);
  document.body.focus();
  const back = pressFromBody("Tab", { shiftKey: true });
  expect(back.defaultPrevented, "Shift+Tab at the root is consumed").toBe(true);
  expect(document.activeElement, "backward entry lands on the last stop").toBe(second);
  second.blur();
  const fwd = pressFromBody("Tab");
  expect(fwd.defaultPrevented, "forward Tab at the root is consumed").toBe(true);
  expect(document.activeElement, "forward entry lands on the first stop").toBe(first);
});

it("backward entry with no reachable stop lands on the dialog itself", () => {
  const { container } = render(<Surface allDisabled />);
  const section = container.querySelector("section") as HTMLElement;
  document.body.focus();
  const back = pressFromBody("Tab", { shiftKey: true });
  expect(back.defaultPrevented).toBe(true);
  expect(document.activeElement, "no stop to reach: the surface itself takes focus").toBe(section);
});

it("leaves a composing Tab untouched at the page root", () => {
  render(<Surface allDisabled={false} />);
  document.body.focus();
  const e = pressFromBody("Tab", { isComposing: true });
  expect(e.defaultPrevented, "a composition owns its Tab").toBe(false);
  expect(document.activeElement, "the composing Tab moves nothing").toBe(document.body);
});
