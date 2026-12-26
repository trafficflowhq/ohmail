/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useAwaySchedule } from "../../src/settings/away/schedule.js";

const frame = vi.hoisted(() => ({ current: null as HTMLDivElement | null }));
vi.mock("../../src/frame/FrameRoot.js", () => ({ useFrameElement: () => frame }));

let host: HTMLDivElement | null = null;

function mount() {
  host = document.createElement("div");
  document.body.append(host);
  frame.current = host;
  return renderHook(() => useAwaySchedule({ enabled: true, startsAt: null, endsAt: "2026-12-01T13:00:00Z" }));
}

function jump(iso: string) {
  vi.setSystemTime(new Date(iso));
}

function focus() {
  act(() => host?.ownerDocument.defaultView?.dispatchEvent(new Event("focus")));
}

function hiddenReturn() {
  act(() => host?.ownerDocument.dispatchEvent(new Event("visibilitychange")));
}

afterEach(() => {
  frame.current = null;
  host?.remove();
  host = null;
  vi.useRealTimers();
});

it("re-reads the saved schedule when the window takes focus after the clock passed the end", () => {
  vi.useFakeTimers();
  jump("2026-12-01T12:00:00Z");
  const hook = mount();
  expect(hook.result.current.ended).toBe(false);
  jump("2026-12-01T14:00:00Z");
  focus();
  expect(hook.result.current.ended).toBe(true);
});

it("follows a backward clock correction back to running, and the timer still wakes it later", () => {
  vi.useFakeTimers();
  jump("2026-12-01T12:00:00Z");
  const hook = mount();
  expect(hook.result.current.ended).toBe(false);
  jump("2026-12-01T14:00:00Z");
  focus();
  expect(hook.result.current.ended).toBe(true);
  jump("2026-12-01T12:00:00Z");
  hiddenReturn();
  expect(hook.result.current.ended).toBe(false);
  act(() => vi.advanceTimersByTime(60 * 60 * 1000));
  expect(hook.result.current.ended).toBe(true);
});
