/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { LiveBodyOutcome, LiveBodyWire } from "../../src/reading/live-body.js";
import { useLiveBody } from "../../src/reading/live-body.js";

type Resolve = (out: LiveBodyOutcome) => void;

function deferredWire() {
  const answers: Resolve[] = [];
  const asked: string[] = [];
  const wire: LiveBodyWire = (messageId) => {
    asked.push(messageId);
    return new Promise<LiveBodyOutcome>((resolve) => {
      answers.push(resolve);
    });
  };
  return { wire, answers, asked };
}

describe("useLiveBody across id changes", () => {
  it("returning to the first letter shows idle, not a load that was left", async () => {
    const { wire, answers, asked } = deferredWire();
    const hook = renderHook((props: { id: string }) => useLiveBody(props.id, wire), {
      initialProps: { id: "a" },
    });
    act(() => hook.result.current.load?.());
    hook.rerender({ id: "b" });
    await act(async () => {
      answers[0]({ kind: "loaded", text: "old", html: null });
    });
    hook.rerender({ id: "a" });
    expect(hook.result.current.live).toEqual({ state: "idle" });
    expect(asked.length).toBe(1);
    hook.unmount();
  });

  it("a fresh answer stands after an older one arrives late", async () => {
    const { wire, answers, asked } = deferredWire();
    const hook = renderHook((props: { id: string }) => useLiveBody(props.id, wire), {
      initialProps: { id: "a" },
    });
    act(() => hook.result.current.load?.());
    hook.rerender({ id: "b" });
    hook.rerender({ id: "a" });
    act(() => hook.result.current.load?.());
    await act(async () => {
      answers[1]({ kind: "loaded", text: "fresh", html: null });
    });
    expect(hook.result.current.live).toEqual({ kind: "loaded", text: "fresh", html: null });
    await act(async () => {
      answers[0]({ kind: "loaded", text: "old", html: null });
    });
    expect(hook.result.current.live).toEqual({ kind: "loaded", text: "fresh", html: null });
    expect(asked).toEqual(["a", "a"]);
    hook.unmount();
  });
});
