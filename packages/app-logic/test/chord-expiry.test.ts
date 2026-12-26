/** @vitest-environment jsdom */
/**
 * A half-typed sequence must not survive a backwards clock: the age of the armed prefix is only
 * trustworthy while the clock still moves forward. Once the second key arrives with a time older
 * than the prefix, the sequence is forgotten — and the key runs on its own, exactly as after expiry.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKeymapStore, type KeyBinding } from "../src/keys/keymap.js";

const press = (key: string) => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true }));
};

let goToOhbox: ReturnType<typeof vi.fn>;
let open: ReturnType<typeof vi.fn>;
let clock: ReturnType<typeof vi.spyOn>;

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
  clock = vi.spyOn(Date, "now").mockReturnValue(5000000);
});
afterEach(() => {
  clock.mockRestore();
  cleanup();
});

describe("forgetting a half-typed shortcut when the clock moves backwards", () => {
  it("forgets the sequence when the second key arrives before the prefix: o runs alone", () => {
    const view = mountView();
    press("g");
    clock.mockReturnValue(1400000);
    press("o");
    view.unmount();
    expect(goToOhbox).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("keeps the sequence while the clock moves forward: g then o runs the sequence only", () => {
    const view = mountView();
    press("g");
    clock.mockReturnValue(5000100);
    press("o");
    view.unmount();
    expect(goToOhbox).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });
});
