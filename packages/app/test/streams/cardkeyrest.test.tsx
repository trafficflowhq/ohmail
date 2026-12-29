/** @vitest-environment jsdom */
/**
 * Keys pressed on a control inside a writing surface (the reply) stay the control's: no step of the stream, no
 * prevented key. The same key on a button outside it steps once, as before.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { KEY_WRITING } from "@ohmail/app-logic/keys";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StreamModel } from "@ohmail/app-logic/streams";
import { useStreamKeys } from "../../src/stream/keys.js";

function modelOf(stepTo: (at: string) => void): StreamModel {
  return {
    items: [{ id: "a" }, { id: "b" }],
    openId: "a",
    current: null,
    standingId: null,
    stepTo,
  } as unknown as StreamModel;
}

function press(key: string, on: Element): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  on.dispatchEvent(event);
  return event;
}

afterEach(cleanup);

describe("a step key on a control inside the reply", () => {
  it("leaves the writing surface alone and still steps from a button outside it", () => {
    const stepTo = vi.fn();
    renderHook(() => useStreamKeys(true, document.body, modelOf(stepTo)));

    const writing = document.createElement("div");
    writing.setAttribute(KEY_WRITING, "");
    const button = document.createElement("button");
    writing.append(button);
    document.body.append(writing);

    // Inside the writing surface: both keys are the control's own.
    const down = press("ArrowDown", button);
    const j = press("j", button);
    expect(down.defaultPrevented).toBe(false);
    expect(j.defaultPrevented).toBe(false);
    expect(stepTo).not.toHaveBeenCalled();

    // Outside it: the key belongs to the stream again, one step to the next item.
    button.remove();
    document.body.append(button);
    const free = press("ArrowDown", button);
    expect(free.defaultPrevented).toBe(true);
    expect(stepTo.mock.calls).toEqual([["b"]]);

    button.remove();
    writing.remove();
  });
});
