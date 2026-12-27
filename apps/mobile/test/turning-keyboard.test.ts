/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

type Frame = { endCoordinates: { height: number } };

const { listeners } = vi.hoisted(() => ({ listeners: new Map<string, (e: Frame) => void>() }));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Keyboard: {
    metrics: () => undefined,
    addListener: (name: string, fn: (e: Frame) => void) => {
      listeners.set(name, fn);
      return { remove: () => listeners.delete(name) };
    },
  },
}));

import { useKeyboardHeight, watchKeyboardHeight } from "../src/ui/keyboard-lift";

afterEach(() => {
  cleanup();
  listeners.clear();
});

/** Deliver one keyboard event to whoever subscribed to that name. */
const emit = (name: string, height?: number) => {
  const fn = listeners.get(name);
  if (fn === undefined) return;
  act(() => fn({ endCoordinates: { height: height ?? 0 } }));
};

it("the hook follows a frame change while the keyboard stays up", () => {
  const { result } = renderHook(() => useKeyboardHeight());
  emit("keyboardWillShow", 320);
  expect(result.current).toBe(320);
  emit("keyboardWillChangeFrame", 212);
  expect(result.current).toBe(212);
});

it("the watcher forwards show and frame changes with the late events", () => {
  const seen: number[] = [];
  const stop = watchKeyboardHeight((height) => { seen.push(height); });
  emit("keyboardDidShow", 320);
  emit("keyboardDidChangeFrame", 212);
  expect(seen).toEqual([320, 212]);
  stop();
});

it("a frame after hiding leaves the reading at zero and stops leave nothing", () => {
  const seen: number[] = [];
  const stop = watchKeyboardHeight((height) => { seen.push(height); });
  emit("keyboardDidShow", 320);
  emit("keyboardDidHide");
  emit("keyboardDidChangeFrame", 212);
  expect(seen).toEqual([320, 0]);
  stop();
  expect(listeners.size).toBe(0);
});