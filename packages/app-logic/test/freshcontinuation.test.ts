/** @vitest-environment jsdom */
/**
 * Only a fresh key continues an active sequence: while `g` is armed, an autorepeated
 * `h` (the held key between two presses) must not complete `g h` — the `o` that follows
 * still belongs to `g o`. A repeated standalone key still runs.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKeymapStore, type KeyBinding } from "../src/keys/keymap.js";

const press = (key: string, repeat = false) => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true, repeat }));
};

let goHistory: ReturnType<typeof vi.fn>;
let goOhbox: ReturnType<typeof vi.fn>;
let open: ReturnType<typeof vi.fn>;
let down: ReturnType<typeof vi.fn>;
let clock: ReturnType<typeof vi.spyOn>;
let ran: string[];

const record =
  (label: string, fn: ReturnType<typeof vi.fn>) =>
  (...args: unknown[]) => {
    ran.push(label);
    fn(...args);
  };

function mountView() {
  const bindings: KeyBinding[] = [
    { chord: "g h", group: "navigate", label: "Go to History", run: record("g h", goHistory) },
    { chord: "g o", group: "navigate", label: "Go to Ohbox", run: record("g o", goOhbox) },
    { chord: "o", group: "navigate", label: "Open the letter", run: record("o", open) },
    { chord: "j", group: "navigate", label: "Next letter", run: record("j", down) },
  ];
  const view = renderHook(() => useKeymapStore());
  act(() => {
    view.result.current.register({ scope: "view", get: () => bindings });
  });
  return view;
}

beforeEach(() => {
  ran = [];
  goHistory = vi.fn();
  goOhbox = vi.fn();
  open = vi.fn();
  down = vi.fn();
  clock = vi.spyOn(Date, "now").mockReturnValue(5000000);
});
afterEach(() => {
  clock.mockRestore();
  cleanup();
});

describe("a held key cannot choose history during go to ohbox", () => {
  it("a repeated h while g is armed does not complete g h: the later o runs g o only", () => {
    const view = mountView();
    press("g");
    press("h", true);
    press("o");
    view.unmount();
    expect(ran).toEqual(["g o"]);
    expect(goHistory).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("a fresh g h runs g h, and a repeated j afterwards still runs j", () => {
    const view = mountView();
    press("g");
    press("h");
    press("j", true);
    view.unmount();
    expect(ran).toEqual(["g h", "j"]);
    expect(down).toHaveBeenCalledTimes(1);
    expect(goOhbox).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });
});
