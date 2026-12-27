/** @vitest-environment jsdom */
/**
 * A reader control can take a key — the conversation squares walk with the arrows and keep the
 * press to themselves. A key that never reaches the dispatcher ends a half-typed sequence: the
 * next key is a fresh press, not the tail of `g o`.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKeymapStore, type KeyBinding } from "../src/keys/keymap.js";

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

function press(key: string, repeat = false) {
  button.dispatchEvent(new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true }));
}

beforeEach(() => {
  next = vi.fn();
  goToOhbox = vi.fn();
  button = document.createElement("button");
  // A control that walks squares takes the arrow and keeps it.
  button.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.stopPropagation();
      event.preventDefault();
    }
  });
  document.body.append(button);
  button.focus();
});

afterEach(() => {
  cleanup();
  button.remove();
});

describe("a key a control takes between the keys of a sequence", () => {
  it("ends the sequence, so the key after the stopped one is fresh: j runs Next", () => {
    mountView();
    press("g");
    press("ArrowDown");
    press("j");
    expect(next).toHaveBeenCalledTimes(1);
    expect(goToOhbox).not.toHaveBeenCalled();
  });

  it("drops the interrupted sequence, so o after the stopped key runs nothing", () => {
    mountView();
    press("g");
    press("ArrowDown");
    press("o");
    expect(next).not.toHaveBeenCalled();
    expect(goToOhbox).not.toHaveBeenCalled();
  });

  it("keeps the sequence when no key is stopped, held repeats included", () => {
    mountView();
    press("g");
    press("g", true);
    press("o");
    expect(goToOhbox).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
  });
});
