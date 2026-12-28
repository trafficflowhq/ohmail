/** @vitest-environment jsdom */
import { cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

type Frame = { endCoordinates: { height: number } };

const { native, listeners } = vi.hoisted(() => ({
  native: { os: "android", height: undefined as number | undefined },
  listeners: new Map<string, (e: Frame) => void>(),
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return native.os;
    },
  },
  Keyboard: {
    metrics: () => (native.height === undefined ? undefined : { height: native.height }),
    addListener: (name: string, fn: (e: Frame) => void) => {
      listeners.set(name, fn);
      return { remove: () => listeners.delete(name) };
    },
  },
}));

import { watchKeyboardHeight } from "../src/ui/keyboard-lift";

afterEach(() => {
  cleanup();
  listeners.clear();
  native.os = "android";
  native.height = undefined;
});

/** Deliver one keyboard event to whoever subscribed to that name. */
const emit = (name: string, height = 0) => listeners.get(name)?.({ endCoordinates: { height } });

it("a late subscriber on android hears the open keyboard before any event", () => {
  native.os = "android";
  native.height = 312;
  const seen: number[] = [];
  const stop = watchKeyboardHeight((height) => { seen.push(height); });
  expect(seen).toEqual([312]);
  emit("keyboardDidHide");
  expect(seen).toEqual([312, 0]);
  stop();
  expect(listeners.size).toBe(0);
});

it("a late subscriber on ios hears the open keyboard before any event", () => {
  native.os = "ios";
  native.height = 312;
  const seen: number[] = [];
  const stop = watchKeyboardHeight((height) => { seen.push(height); });
  expect(seen).toEqual([312]);
  emit("keyboardDidHide");
  expect(seen).toEqual([312, 0]);
  stop();
  expect(listeners.size).toBe(0);
});

it("with no metric a late subscriber stays quiet until the keyboard shows", () => {
  native.height = undefined;
  const seen: number[] = [];
  const stop = watchKeyboardHeight((height) => { seen.push(height); });
  expect(seen).toEqual([]);
  emit("keyboardDidShow", 240);
  expect(seen).toEqual([240]);
  stop();
});