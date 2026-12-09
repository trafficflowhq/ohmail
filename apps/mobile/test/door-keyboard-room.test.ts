import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cell } from "../web/src/cells";
import { keyboardRoom } from "../web/src/door/keyboard-room";

/**
 * THE DOOR'S ACTION STANDS ABOVE THE KEYBOARD. The iPhone's web view lays the page out under the keyboard and only
 * its visual viewport shrinks, so a door step's press at the foot of the page was covered while a blank was typed in
 * (the Pair press under the paste-link blank). Android's web view shrinks the layout itself. The door's stage gives
 * back the part of the window the keyboard covers, and only that part, whichever of the two the system does.
 */

function fakeWindow(innerHeight: number) {
  const listeners = new Map<string, Set<() => void>>();
  const on = (type: string, fn: () => void) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type)!.add(fn);
  };
  const off = (type: string, fn: () => void) => listeners.get(type)?.delete(fn);
  const visualViewport = { height: innerHeight, offsetTop: 0, scale: 1, addEventListener: on, removeEventListener: off };
  const frames: (() => void)[] = [];
  const win = {
    innerHeight,
    visualViewport,
    requestAnimationFrame: (fn: () => void) => frames.push(fn),
    cancelAnimationFrame: () => undefined,
    addEventListener: on,
    removeEventListener: off,
  };
  /* The next frame, as the browser draws it: what was scheduled runs now. */
  const flush = () => { for (const fn of frames.splice(0)) fn(); };
  const fire = (type: string) => { for (const fn of listeners.get(type) ?? []) fn(); flush(); };
  const style = new Map<string, string>();
  const root = {
    style: {
      setProperty: (name: string, value: string) => void style.set(name, value),
      removeProperty: (name: string) => void style.delete(name),
    },
  };
  return { win, visualViewport, fire, flush, style, root, listeners };
}

describe("the door's room above the keyboard", () => {
  it("gives back what the keyboard covers on the iPhone, where only the visual viewport shrinks", () => {
    const f = fakeWindow(844);
    const keyboard = cell({ height: 0 });
    const stop = keyboardRoom(f.win as never, keyboard, f.root as never);
    expect(f.style.has("--way-keyboard"), "no keyboard, no room taken").toBe(false);
    keyboard.set({ height: 336 });
    f.visualViewport.height = 508;
    f.fire("resize");
    expect(f.style.get("--way-keyboard")).toBe("336px");
    keyboard.set({ height: 0 });
    f.visualViewport.height = 844;
    f.fire("resize");
    expect(f.style.has("--way-keyboard"), "the room is given back when the keyboard goes").toBe(false);
    stop();
  });

  it("takes native's height while the visual viewport has not caught up", () => {
    const f = fakeWindow(844);
    const keyboard = cell({ height: 0 });
    keyboardRoom(f.win as never, keyboard, f.root as never);
    keyboard.set({ height: 336 });
    f.flush();
    expect(f.style.get("--way-keyboard")).toBe("336px");
  });

  it("takes nothing where the system already shrank the layout (Android)", () => {
    const f = fakeWindow(915);
    const keyboard = cell({ height: 0 });
    keyboardRoom(f.win as never, keyboard, f.root as never);
    f.win.innerHeight = 600;
    f.visualViewport.height = 600;
    keyboard.set({ height: 315 });
    f.fire("resize");
    expect(f.style.has("--way-keyboard")).toBe(false);
  });

  it("stops listening when the page goes", () => {
    const f = fakeWindow(844);
    const keyboard = cell({ height: 0 });
    const stop = keyboardRoom(f.win as never, keyboard, f.root as never);
    stop();
    keyboard.set({ height: 336 });
    f.flush();
    expect(f.style.has("--way-keyboard")).toBe(false);
    expect([...f.listeners.values()].every((s) => s.size === 0)).toBe(true);
  });

  it("is the room the door's stage stands in, and the door page takes it", () => {
    const css = readFileSync(fileURLToPath(new URL("../../../packages/app/src/doors/stage/placement.css", import.meta.url)), "utf8");
    expect(css).toMatch(/\.way-stage \{[^}]*bottom: var\(--way-keyboard, 0px\);/);
    const main = readFileSync(fileURLToPath(new URL("../web/src/door/main.tsx", import.meta.url)), "utf8");
    expect(main).toMatch(/keyboardRoom\(window, door\.facts\.keyboard, document\.documentElement\)/);
  });
});
