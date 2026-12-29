/** @vitest-environment jsdom */
/**
 * The desktop engines hand a mouse press over before keys still waiting: keys typed BEFORE
 * the press arrive AFTER it, each with a timeStamp earlier than the press's. Outside a text
 * field those late keys are stopped where the keymap first sees them — no command runs and
 * no other listener hears them.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKeymapStore, type KeyBinding } from "../../src/keys/keymap.js";

function keyOn(target: EventTarget, key: string, at: number) {
  const e = new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true });
  Object.defineProperty(e, "timeStamp", { value: at });
  target.dispatchEvent(e);
  return e;
}

function pressAt(at: number) {
  const e = new Event("pointerdown", { bubbles: true });
  Object.defineProperty(e, "timeStamp", { value: at });
  document.body.dispatchEvent(e);
}

let compose: ReturnType<typeof vi.fn>;
let goToOhbox: ReturnType<typeof vi.fn>;
let move: ReturnType<typeof vi.fn>;
let heard: ReturnType<typeof vi.fn>;
let detach: () => void;

function mountView() {
  const bindings: KeyBinding[] = [
    { chord: "g o", group: "navigate", label: "Go to Ohbox", run: goToOhbox },
    { chord: "o", group: "navigate", label: "Open", run: move },
    { chord: "c", group: "message", label: "New message", run: compose },
  ];
  const view = renderHook(() => useKeymapStore());
  act(() => {
    view.result.current.register({ scope: "view", get: () => bindings });
  });
  const onSecond = (e: Event) => heard(e);
  document.addEventListener("keydown", onSecond);
  detach = () => document.removeEventListener("keydown", onSecond);
  return view;
}

beforeEach(() => {
  compose = vi.fn();
  goToOhbox = vi.fn();
  move = vi.fn();
  heard = vi.fn();
});

afterEach(() => {
  detach();
  cleanup();
});

describe("a key typed before the press but heard after it", () => {
  it("runs no command and no other listener when it lands on the page", () => {
    mountView();
    pressAt(1000);
    keyOn(document.body, "c", 990);
    expect(compose).not.toHaveBeenCalled();
    expect(heard).not.toHaveBeenCalled();
  });

  it("runs the command for a key at or after the press", () => {
    mountView();
    pressAt(1000);
    keyOn(document.body, "c", 1000);
    keyOn(document.body, "c", 1010);
    expect(compose).toHaveBeenCalledTimes(2);
  });

  it("leaves a key into a text field as today: heard, not prevented", () => {
    mountView();
    const field = document.createElement("textarea");
    document.body.append(field);
    pressAt(1000);
    const e = keyOn(field, "c", 990);
    expect(e.defaultPrevented).toBe(false);
    expect(heard).toHaveBeenCalledTimes(1);
    field.remove();
  });

  it("runs the command when the press is five seconds older, a clock that cannot be compared", () => {
    mountView();
    pressAt(9000);
    keyOn(document.body, "c", 990);
    expect(compose).toHaveBeenCalledTimes(1);
  });

  it("runs the command when no press came before", () => {
    mountView();
    keyOn(document.body, "c", 990);
    expect(compose).toHaveBeenCalledTimes(1);
  });

  it("stops the late continuation of a sequence and lets a fresh pair run", () => {
    mountView();
    keyOn(document.body, "g", 1100);
    pressAt(1200);
    keyOn(document.body, "o", 1150);
    expect(goToOhbox).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
    keyOn(document.body, "g", 1300);
    keyOn(document.body, "o", 1310);
    expect(goToOhbox).toHaveBeenCalledTimes(1);
    expect(move).not.toHaveBeenCalled();
  });
});
