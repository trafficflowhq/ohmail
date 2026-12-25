/** @vitest-environment jsdom */
/**
 * SHIFT AND THE ARROWS STAY FOR TEXT SELECTION: with Shift held, Shift+ArrowDown and Shift+ArrowUp are left to the
 * page — no step, nothing prevented — as with Ctrl, Meta or Alt held alone. Bare arrow keys still step the stream,
 * and after unmount no key moves anything.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StreamModel } from "@ohmail/app-logic/streams";
import { useStreamKeys } from "../../src/stream/keys.js";

function streamOf(stepTo: (id: string) => void): StreamModel {
  return {
    items: ["a", "b", "c", "d"].map((id) => ({ id })),
    openId: "b",
    current: null,
    standingId: null,
    stepTo,
  } as unknown as StreamModel;
}

function mount(stepTo: (id: string) => void): void {
  renderHook(() => useStreamKeys(true, document.body, streamOf(stepTo)));
}

function press(key: string, mods: Record<string, boolean> = {}): KeyboardEvent {
  const holder = document.createElement("p");
  document.body.append(holder);
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods });
  holder.dispatchEvent(event);
  holder.remove();
  return event;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("shift and the arrows stay for text selection", () => {
  it.each([
    ["Shift+ArrowDown", "ArrowDown", { shiftKey: true }],
    ["Shift+ArrowUp", "ArrowUp", { shiftKey: true }],
    ["Ctrl+ArrowDown", "ArrowDown", { ctrlKey: true }],
    ["Ctrl+ArrowUp", "ArrowUp", { ctrlKey: true }],
    ["Meta+ArrowDown", "ArrowDown", { metaKey: true }],
    ["Meta+ArrowUp", "ArrowUp", { metaKey: true }],
    ["Alt+ArrowDown", "ArrowDown", { altKey: true }],
    ["Alt+ArrowUp", "ArrowUp", { altKey: true }],
  ])("%s steps nothing and prevents nothing", (_name, key, mods) => {
    const stepTo = vi.fn();
    mount(stepTo);
    const event = press(key, mods);
    expect(event.defaultPrevented).toBe(false);
    expect(stepTo).not.toHaveBeenCalled();
  });

  it("bare arrow keys step and prevent, and after unmount no key moves", () => {
    const stepTo = vi.fn();
    mount(stepTo);
    const down = press("ArrowDown");
    expect(down.defaultPrevented).toBe(true);
    expect(stepTo.mock.calls).toEqual([["c"]]);
    const up = press("ArrowUp");
    expect(up.defaultPrevented).toBe(true);
    expect(stepTo.mock.calls).toEqual([["c"], ["a"]]);
    cleanup();
    const after = press("ArrowDown");
    expect(after.defaultPrevented).toBe(false);
    expect(stepTo.mock.calls).toHaveLength(2);
  });
});
