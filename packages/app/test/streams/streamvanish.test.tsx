/** @vitest-environment jsdom */
/**
 * A staged row whose item left the stream before its frame is painted never opens: the cursor drops it at once, and
 * the paint that was scheduled for it does nothing. A row that survives a reorder keeps its staged paint.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CursorStaging } from "@ohmail/app-logic/ohbox";
import type { StreamModel } from "@ohmail/app-logic/streams";
import * as frameCommands from "../../src/frame/commands.js";
import * as stagingHooks from "../../src/ohbox/staging.js";
import { NONE } from "../../src/host/index.js";
import { StreamState, useStreamStaged } from "../../src/stream/StreamAbove.js";
import { useStreamKeys } from "../../src/stream/keys.js";

/** A staging whose frame is painted when the test says so. */
function frames(): { staging: CursorStaging; paint: () => void } {
  const waiting: Array<() => void> = [];
  return {
    staging: {
      afterPaint(run) {
        waiting.push(run);
        return () => waiting.splice(waiting.indexOf(run) >>> 0, 1);
      },
      after(_ms, run) {
        waiting.push(run);
        return () => waiting.splice(waiting.indexOf(run) >>> 0, 1);
      },
      now: (run) => run(),
    },
    paint: () => {
      for (const run of waiting.splice(0)) run();
    },
  };
}
function modelOf(ids: string[], stepTo: (id: string) => void): StreamModel {
  return {
    items: ids.map((id) => ({ id })),
    openId: "a",
    current: null,
    standingId: null,
    scroller: document.body,
    stepTo,
  } as unknown as StreamModel;
}
function mounted(stepTo: (id: string) => void, ids: string[]) {
  const { staging, paint } = frames();
  vi.spyOn(frameCommands, "useFrame").mockReturnValue({
    host: { features: { reader: NONE } },
  } as unknown as ReturnType<typeof frameCommands.useFrame>);
  vi.spyOn(stagingHooks, "useCursorStaging").mockReturnValue(staging);
  const state: { model: StreamModel } = { model: modelOf(ids, stepTo) };
  const view = renderHook(
    () => {
      const staged = useStreamStaged();
      useStreamKeys(true, document.body, state.model, staged);
      return () => staged?.read() ?? null;
    },
    { wrapper: ({ children }) => <StreamState model={state.model}>{children}</StreamState> },
  );
  return {
    view,
    paint,
    replace: (next: string[]) => {
      state.model = modelOf(next, stepTo);
      view.rerender();
    },
    press: () =>
      act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }))),
  };
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("a staged row that left the stream", () => {
  it("drops the cursor when its item is gone, and the paint opens nothing", () => {
    const stepTo = vi.fn();
    const { view, paint, replace, press } = mounted(stepTo, ["a", "b", "c"]);
    press();
    expect(view.result.current(), "the row shown as the cursor's").toBe("b");
    replace(["a", "c"]);
    expect(view.result.current(), "the removed item is dropped from the cursor").toBeNull();
    act(paint);
    expect(stepTo, "the removed item is not opened").not.toHaveBeenCalled();
  });

  it("keeps the staged paint for a row that survives a reorder", () => {
    const stepTo = vi.fn();
    const { view, paint, replace, press } = mounted(stepTo, ["a", "b", "c"]);
    press();
    replace(["b", "a", "c"]);
    expect(view.result.current(), "the row stays shown through the reorder").toBe("b");
    expect(stepTo, "the item is not opened before its frame is painted").not.toHaveBeenCalled();
    act(paint);
    expect(stepTo.mock.calls).toEqual([["b"]]);
  });
});
