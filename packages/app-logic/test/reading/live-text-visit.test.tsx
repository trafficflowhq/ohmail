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

describe("useLiveBody on a return visit", () => {
  it("a loaded body does not come back with the letter: idle, one request", async () => {
    const { wire, answers, asked } = deferredWire();
    const hook = renderHook((props: { id: string }) => useLiveBody(props.id, wire), {
      initialProps: { id: "a" },
    });
    act(() => hook.result.current.load?.());
    await act(async () => {
      answers[0]({ kind: "loaded", text: "old", html: null });
    });
    expect(hook.result.current.live).toEqual({ kind: "loaded", text: "old", html: null });
    hook.rerender({ id: "b" });
    hook.rerender({ id: "a" });
    expect(hook.result.current.live).toEqual({ state: "idle" });
    expect(asked.length).toBe(1);
    hook.unmount();
  });

  it("a completed refusal stays dropped on the return too", async () => {
    const { wire, answers, asked } = deferredWire();
    const hook = renderHook((props: { id: string }) => useLiveBody(props.id, wire), {
      initialProps: { id: "a" },
    });
    act(() => hook.result.current.load?.());
    await act(async () => {
      answers[0]({ kind: "refused", reason: "busy" });
    });
    expect(hook.result.current.live).toEqual({ kind: "refused", reason: "busy" });
    hook.rerender({ id: "b" });
    hook.rerender({ id: "a" });
    expect(hook.result.current.live).toEqual({ state: "idle" });
    expect(asked.length).toBe(1);
    hook.unmount();
  });

  it("a fresh wire function keeps the load; a missing wire drops it and staying gone", async () => {
    const { wire, answers, asked } = deferredWire();
    const hook = renderHook(
      (props: { id: string; wire: LiveBodyWire | undefined }) => useLiveBody(props.id, props.wire),
      { initialProps: { id: "a", wire } },
    );
    act(() => hook.result.current.load?.());
    await act(async () => {
      answers[0]({ kind: "loaded", text: "old", html: null });
    });
    expect(hook.result.current.live).toEqual({ kind: "loaded", text: "old", html: null });
    const wrapped: LiveBodyWire = (messageId) => wire(messageId);
    hook.rerender({ id: "a", wire: wrapped });
    expect(hook.result.current.live).toEqual({ kind: "loaded", text: "old", html: null });
    hook.rerender({ id: "a", wire: undefined });
    expect(hook.result.current.live).toEqual({ state: "idle" });
    expect(hook.result.current.load).toBeNull();
    hook.rerender({ id: "a", wire });
    expect(hook.result.current.live).toEqual({ state: "idle" });
    expect(asked.length).toBe(1);
    hook.unmount();
  });
});
