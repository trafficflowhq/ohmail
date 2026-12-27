/** @vitest-environment jsdom */
/**
 * A pointer press in the middle of a half-typed sequence is a new intent: the prefix stops being
 * armed, so the key after the click is a fresh keypress rather than the tail of `g o`.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKeymapStore, type KeyBinding } from "../src/keys/keymap.js";

const press = (key: string) => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true }));
};

let next: ReturnType<typeof vi.fn>;
let goToOhbox: ReturnType<typeof vi.fn>;
let button: HTMLButtonElement;

function mountView() {
  const bindings: KeyBinding[] = [
    { chord: "g o", group: "navigate", label: "Go to Ohbox", run: goToOhbox },
    { chord: "j", group: "navigate", label: "Next", run: next },
  ];
  const view = renderHook(() => useKeymapStore());
  act(() => {
    view.result.current.register({ scope: "view", get: () => bindings });
  });
  return view;
}

beforeEach(() => {
  next = vi.fn();
  goToOhbox = vi.fn();
  button = document.createElement("button");
  // A control that stops the press must still reach the sequence.
  button.addEventListener("pointerdown", (event) => event.stopPropagation());
  document.body.append(button);
});

afterEach(() => {
  cleanup();
  button.remove();
});

describe("a pointer press between the keys of a sequence", () => {
  it("drops the prefix on the press, so the key after the click is fresh", () => {
    mountView();
    press("g");
    button.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    button.focus();
    button.click();
    press("j");
    expect(next).toHaveBeenCalledTimes(1);
    expect(goToOhbox).not.toHaveBeenCalled();
  });

  it("keeps the sequence with no pointer press: j after g is nothing, g o still runs", () => {
    const view = mountView();
    press("g");
    press("j");
    expect(next).not.toHaveBeenCalled();
    expect(goToOhbox).not.toHaveBeenCalled();
    press("g");
    press("o");
    expect(goToOhbox).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
    view.unmount();
  });
});
