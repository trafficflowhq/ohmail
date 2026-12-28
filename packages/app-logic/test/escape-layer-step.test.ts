/** @vitest-environment jsdom */
/**
 * A held Escape acts once. The first press closes the letter over the list; the same held
 * press must not then fall through to the place's Back, which the closed letter had exposed.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useKeymapStore, type KeyBinding } from "../src/keys/keymap.js";

const press = (key: string, repeat = false) => {
  const event = new KeyboardEvent("keydown", { key, cancelable: true, repeat });
  document.dispatchEvent(event);
  return event;
};

let close: ReturnType<typeof vi.fn>;
let back: ReturnType<typeof vi.fn>;
let step: ReturnType<typeof vi.fn>;

/** A letter standing over a place: overlay Escape closes it, view Escape goes Back. */
function mountLetterOverPlace() {
  let letterOpen = true;
  const overlay: KeyBinding[] = [
    {
      chord: "Escape",
      group: "app",
      label: "Close the letter",
      inInput: true,
      run: () => {
        letterOpen = false;
        close();
      },
    },
  ];
  const view: KeyBinding[] = [
    { chord: "Escape", group: "navigate", label: "Go back", run: back },
    { chord: "ArrowDown", group: "navigate", label: "Next", run: step },
  ];
  const store = renderHook(() => useKeymapStore());
  act(() => {
    store.result.current.register({
      scope: "overlay",
      get: () => (letterOpen ? overlay : []),
    });
    store.result.current.register({ scope: "view", get: () => view });
  });
  return store;
}

afterEach(cleanup);

describe("one held Escape, one action", () => {
  it("closes the letter without letting the same hold reach Back", () => {
    close = vi.fn();
    back = vi.fn();
    mountLetterOverPlace();
    const first = press("Escape");
    const held = press("Escape", true);
    expect(first.defaultPrevented).toBe(true);
    expect(held.defaultPrevented).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
    expect(back).not.toHaveBeenCalled();
    const next = press("Escape");
    expect(next.defaultPrevented).toBe(true);
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("leaves a held arrow walking: only Escape acts once per press", () => {
    close = vi.fn();
    back = vi.fn();
    step = vi.fn();
    mountLetterOverPlace();
    press("ArrowDown");
    press("ArrowDown", true);
    expect(step).toHaveBeenCalledTimes(2);
  });
});
