/** @vitest-environment jsdom */
/**
 * COMPOSING KEYS STAGE NOTHING: while an input method composes, ArrowDown with isComposing or an arrow with the
 * composition keyCode both leave the stream and the cursor's staging untouched — neither walks nor consumes the key.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StagedCursor } from "@ohmail/app-logic/ohbox";
import type { StreamModel } from "@ohmail/app-logic/streams";
import { useStagedKeys } from "../../src/ohbox/staging.js";
import { useStreamKeys } from "../../src/stream/keys.js";

function stubCursor(): StagedCursor {
  return {
    read: () => null,
    subscribe: () => () => {},
    stage: vi.fn(),
    key: vi.fn(),
    rest: vi.fn(),
    flush: vi.fn(),
    drop: vi.fn(),
  };
}

function streamModel(): StreamModel {
  return {
    items: ["a", "b", "c", "d"].map((id) => ({ id })),
    openId: "b",
    current: null,
    standingId: null,
    stepTo: vi.fn(),
  } as unknown as StreamModel;
}

function mount(model: StreamModel, cursor: StagedCursor): void {
  renderHook(() => {
    useStagedKeys(cursor, () => document);
    useStreamKeys(true, document.body, model, cursor);
  });
}

function press(init: KeyboardEventInit): { down: KeyboardEvent; up: KeyboardEvent } {
  const down = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  document.body.dispatchEvent(down);
  const up = new KeyboardEvent("keyup", { bubbles: true, cancelable: true, ...init });
  document.body.dispatchEvent(up);
  return { down, up };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("composing arrows leave the open letter alone", () => {
  it("ArrowDown while composing moves nothing and stays unprevented", () => {
    const model = streamModel();
    const cursor = stubCursor();
    mount(model, cursor);
    const { down } = press({ key: "ArrowDown", isComposing: true });
    expect(down.defaultPrevented).toBe(false);
    expect(cursor.key).not.toHaveBeenCalled();
    expect(cursor.stage).not.toHaveBeenCalled();
    expect(cursor.rest).not.toHaveBeenCalled();
    expect(model.stepTo).not.toHaveBeenCalled();
  });

  it("ArrowUp with the composition keyCode moves nothing and stays unprevented", () => {
    const model = streamModel();
    const cursor = stubCursor();
    mount(model, cursor);
    const { down } = press({ key: "ArrowUp", keyCode: 229 });
    expect(down.defaultPrevented).toBe(false);
    expect(cursor.key).not.toHaveBeenCalled();
    expect(cursor.stage).not.toHaveBeenCalled();
    expect(cursor.rest).not.toHaveBeenCalled();
    expect(model.stepTo).not.toHaveBeenCalled();
  });

  it("a plain ArrowDown still walks to c, consumed, and rests on the way up", () => {
    const model = streamModel();
    const cursor = stubCursor();
    mount(model, cursor);
    const { down } = press({ key: "ArrowDown" });
    expect(down.defaultPrevented).toBe(true);
    expect(cursor.key).toHaveBeenCalledWith(1, false);
    expect(cursor.stage).toHaveBeenCalledWith("c", expect.any(Function), 1);
    expect(cursor.rest).toHaveBeenCalledTimes(1);
    expect(model.stepTo).not.toHaveBeenCalled();
  });
});
