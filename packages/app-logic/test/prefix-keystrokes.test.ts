/** @vitest-environment jsdom */
/**
 * A held key must not steal a sequence it is holding open. Holding `g` autorepeats it:
 * the repeat of the prefix must not complete `g g`, and a repeated press must not even
 * arm the sequence — otherwise the `o` that follows belongs to `g o`, not to `o` alone.
 * A standalone repeated key (j held) still navigates on every repeat, unchanged.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKeymapStore, type KeyBinding } from "../src/keys/keymap.js";

const press = (key: string, repeat = false) => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true, repeat }));
};

let goToTop: ReturnType<typeof vi.fn>;
let goOhbox: ReturnType<typeof vi.fn>;
let open: ReturnType<typeof vi.fn>;
let down: ReturnType<typeof vi.fn>;
let clock: ReturnType<typeof vi.spyOn>;

function mountView() {
  const bindings: KeyBinding[] = [
    { chord: "g g", group: "navigate", label: "Jump to the top", run: goToTop },
    { chord: "g o", group: "navigate", label: "Go to Ohbox", run: goOhbox },
    { chord: "o", group: "navigate", label: "Open the letter", run: open },
    { chord: "j", group: "navigate", label: "Next letter", run: down },
  ];
  const view = renderHook(() => useKeymapStore());
  act(() => {
    view.result.current.register({ scope: "view", get: () => bindings });
  });
  return view;
}

beforeEach(() => {
  goToTop = vi.fn();
  goOhbox = vi.fn();
  open = vi.fn();
  down = vi.fn();
  clock = vi.spyOn(Date, "now").mockReturnValue(5000000);
});
afterEach(() => {
  clock.mockRestore();
  cleanup();
});

describe("a held prefix key during a shortcut", () => {
  it("a repeated prefix does not complete g g: the later o runs g o only", () => {
    const view = mountView();
    press("g");
    press("g", true);
    press("o");
    view.unmount();
    expect(goToTop).not.toHaveBeenCalled();
    expect(goOhbox).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it("a fresh repeated prefix does not arm the sequence: o runs alone", () => {
    const view = mountView();
    press("g", true);
    press("o");
    view.unmount();
    expect(goToTop).not.toHaveBeenCalled();
    expect(goOhbox).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("two ordinary g presses run g g once", () => {
    const view = mountView();
    press("g");
    press("g");
    view.unmount();
    expect(goToTop).toHaveBeenCalledTimes(1);
    expect(goOhbox).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("a held prefix runs out: the later o runs alone", () => {
    const view = mountView();
    press("g");
    clock.mockReturnValue(5000000 + 5000);
    press("g", true);
    press("o");
    view.unmount();
    expect(goOhbox).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("a held key whose sequence ran out runs what it means alone", () => {
    const alone = vi.fn();
    const bindings: KeyBinding[] = [
      { chord: "g g", group: "navigate", label: "Jump to the top", run: goToTop },
    ];
    const view = renderHook(() => useKeymapStore());
    act(() => {
      view.result.current.register({ scope: "view", get: () => bindings });
    });
    press("g");
    bindings.push({ chord: "g", group: "navigate", label: "Group", run: alone });
    press("g", true);
    expect(alone).not.toHaveBeenCalled();
    clock.mockReturnValue(5000000 + 5000);
    press("g", true);
    view.unmount();
    expect(alone).toHaveBeenCalledTimes(1);
    expect(goToTop).not.toHaveBeenCalled();
  });

  it("a repeated standalone key still runs: j repeats navigate", () => {
    const view = mountView();
    press("j", true);
    view.unmount();
    expect(down).toHaveBeenCalledTimes(1);
    expect(goToTop).not.toHaveBeenCalled();
  });
});
