/** @vitest-environment jsdom */
/**
 * Arrow keys stay out of a dialog standing over a stream: with a modal on screen — its markup, or a registered gate —
 * the stream's keys leave the key alone, and only once the dialog is gone do they step again.
 */
import { renderHook, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StreamModel } from "@ohmail/app-logic/streams";
import { resetModalGateForTests, useModalGate } from "@ohmail/app-logic/session/modal-gate";
import { useStreamKeys } from "../../src/stream/keys.js";

function streamOf(stepTo: (id: string) => void): StreamModel {
  return {
    items: ["a", "b", "c", "d"].map((id) => ({ id })),
    openId: "a",
    current: null,
    standingId: null,
    stepTo,
  } as unknown as StreamModel;
}

/** A cancelable bubbling keydown at the target, as a real press reaches a window listener. */
function press(target: EventTarget, key: string): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
}

afterEach(() => {
  cleanup();
  resetModalGateForTests();
  vi.restoreAllMocks();
});

describe("the stream's arrow keys under a dialog", () => {
  it("leaves the key alone while the dialog stands, and steps once it is removed", () => {
    const stepTo = vi.fn();
    renderHook(() => useStreamKeys(true, document.body, streamOf(stepTo)));

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    const button = document.createElement("button");
    dialog.append(button);
    document.body.append(dialog);

    expect(press(button, "ArrowDown").defaultPrevented, "the dialog's own button keeps the key").toBe(false);
    expect(press(document.body, "j").defaultPrevented, "the page body under it keeps the key").toBe(false);
    expect(stepTo, "nothing steps behind the dialog").not.toHaveBeenCalled();

    dialog.remove();

    expect(press(document.body, "ArrowDown").defaultPrevented, "the stream takes the key back").toBe(true);
    expect(stepTo).toHaveBeenCalledTimes(1);
    expect(stepTo).toHaveBeenCalledWith("b");
  });

  it("leaves the key alone while a registered gate holds, with no dialog markup at all", () => {
    const stepTo = vi.fn();
    renderHook(() => useStreamKeys(true, document.body, streamOf(stepTo)));
    renderHook(() => useModalGate(true));

    expect(press(document.body, "ArrowDown").defaultPrevented).toBe(false);
    expect(stepTo, "the gate holds the key back even without markup").not.toHaveBeenCalled();
  });
});
