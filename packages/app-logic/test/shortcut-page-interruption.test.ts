/** @vitest-environment jsdom */
/**
 * The first key was typed in THIS window, so a page put away without a window blur — a
 * bubbling visibilitychange, or a pagehide — ends the half-typed sequence: the next key
 * is a fresh keypress, not the end of `g o`.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKeymapStore, type KeyBinding } from "../src/keys/keymap.js";

const press = (key: string) => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true }));
};

let goToOhbox: ReturnType<typeof vi.fn>;
let open: ReturnType<typeof vi.fn>;

function mountView() {
  const bindings: KeyBinding[] = [
    { chord: "g o", group: "navigate", label: "Go to Ohbox", run: goToOhbox },
    { chord: "o", group: "navigate", label: "Open the letter", run: open },
  ];
  const view = renderHook(() => useKeymapStore());
  act(() => {
    view.result.current.register({ scope: "view", get: () => bindings });
  });
  return view;
}

beforeEach(() => {
  goToOhbox = vi.fn();
  open = vi.fn();
});
afterEach(cleanup);

describe("putting the page away without a window blur", () => {
  it("ends the sequence at a bubbling visibilitychange: after the return, o is just o", () => {
    mountView();
    press("g");
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    press("o");
    expect(goToOhbox).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("ends the sequence at a pagehide on the window", () => {
    mountView();
    press("g");
    window.dispatchEvent(new Event("pagehide"));
    press("o");
    expect(goToOhbox).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("keeps the sequence when nothing interrupts it: g then o runs the sequence only", () => {
    mountView();
    press("g");
    press("o");
    expect(goToOhbox).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });
});
