/** @vitest-environment jsdom */
/**
 * A half-typed sequence must not outlive the window that heard it: the `g` of `g o` was typed here,
 * and once the window has lost focus and come back, `o` is `o` again — not the end of `g o`.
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

describe("leaving the window that heard a half-typed shortcut", () => {
  it("drops the sequence across a window blur: after the return, o is just o", () => {
    mountView();
    press("g");
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    press("o");
    expect(goToOhbox).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("keeps the sequence when nothing blurs the window: g then o runs the sequence only", () => {
    mountView();
    press("g");
    press("o");
    expect(goToOhbox).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it("keeps the sequence through a child's blur that does not bubble", () => {
    mountView();
    const input = document.createElement("input");
    document.body.append(input);
    press("g");
    input.dispatchEvent(new FocusEvent("blur"));
    press("o");
    expect(goToOhbox).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it("listens no more once unmounted", () => {
    const added = vi.spyOn(globalThis, "addEventListener");
    const removed = vi.spyOn(globalThis, "removeEventListener");
    const view = mountView();
    press("g");
    press("o");
    view.unmount();
    const blurs = (spy: typeof added) =>
      spy.mock.calls.filter(([type]) => type === "blur").map(([, heard]) => heard);
    expect(blurs(added)).toHaveLength(1);
    expect(blurs(removed as unknown as typeof added)).toEqual(blurs(added));
    added.mockRestore();
    removed.mockRestore();
    press("g");
    press("o");
    expect(goToOhbox).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });
});
