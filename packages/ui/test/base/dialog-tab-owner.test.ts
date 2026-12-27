/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyboardEvent } from "react";
import { cycleTab } from "../../src/base/Overlays/overlay-focus.js";

let box: HTMLElement;
let input: HTMLInputElement;
let done: HTMLButtonElement;

function press(key: string, shiftKey: boolean, extra: Record<string, unknown> = {}) {
  const preventDefault = vi.fn();
  const e = { key, shiftKey, preventDefault, ...extra } as unknown as KeyboardEvent<HTMLElement>;
  cycleTab(e, box);
  return preventDefault;
}

beforeEach(() => {
  document.body.innerHTML = "";
  const section = document.createElement("section");
  input = document.createElement("input");
  done = document.createElement("button");
  done.textContent = "Done";
  section.append(input, done);
  box = section;
  document.body.append(section);
});
afterEach(() => {
  document.body.innerHTML = "";
});

describe("Tab already claimed or a composition stays out of the cycle", () => {
  it("leaves the input alone when the press was already prevented", () => {
    input.focus();
    const tab = press("Tab", false, { defaultPrevented: true });
    expect(tab).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it("leaves the input alone during a live composition", () => {
    input.focus();
    const tab = press("Tab", false, { nativeEvent: { isComposing: true } });
    expect(tab).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it("leaves the input alone on the candidate key code", () => {
    input.focus();
    const tab = press("Tab", false, { nativeEvent: { keyCode: 229 } });
    expect(tab).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it("still moves an ordinary Tab to Done and back with Shift+Tab", () => {
    input.focus();
    const tab = press("Tab", false);
    expect(tab).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(done);
    const shift = press("Tab", true);
    expect(shift).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(input);
  });
});
