/** @vitest-environment jsdom */
/**
 * CAPS LOCK WALKS THE SAME AS LOWERCASE: `J` and `K` with no modifiers step exactly like `j` and `k`, because the
 * shared shortcut matcher already accepts either case; the Shift guard, the staged cursor and `stepOf` stay as they
 * are — Shift+J still belongs to the page.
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

describe("capital J and K walk the stream", () => {
  it("J then K with no modifiers steps to c then a, both prevented", () => {
    const stepTo = vi.fn();
    mount(stepTo);
    const j = press("J");
    expect(j.defaultPrevented).toBe(true);
    const k = press("K");
    expect(k.defaultPrevented).toBe(true);
    expect(stepTo.mock.calls).toEqual([["c"], ["a"]]);
  });

  it("Shift+J stays unprevented and steps nothing", () => {
    const stepTo = vi.fn();
    mount(stepTo);
    const event = press("J", { shiftKey: true });
    expect(event.defaultPrevented).toBe(false);
    expect(stepTo).not.toHaveBeenCalled();
  });
});
