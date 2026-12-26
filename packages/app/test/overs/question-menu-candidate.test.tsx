/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { type KeyboardEvent } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useShortcutsMenu } from "../../src/keys/ShortcutsMenuItem.js";

const h = vi.hoisted(() => ({ over: vi.fn() }));

vi.mock("../../src/frame/commands.js", async () => {
  const { createContext } = await import("react");
  return {
    FrameContext: createContext({
      api: { plan: { device: "desktop" }, commands: { over: h.over } },
    }),
  };
});

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
}));

vi.mock("@ohmail/app-logic/keys", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/keys")>();
  return { ...actual, useBinding: () => ({ chord: "?" }) };
});

afterEach(() => {
  cleanup();
  h.over.mockClear();
});

/** A React key event stub over one native event, with the prevention recorded. */
function keyEvent(nativeInit: KeyboardEventInit) {
  const nativeEvent = new KeyboardEvent("keydown", nativeInit);
  const preventDefault = vi.fn();
  const event = { nativeEvent, preventDefault } as unknown as KeyboardEvent<HTMLDivElement>;
  return { event, nativeEvent, preventDefault };
}

it("keeps the menu open while a question mark is still being composed", () => {
  const close = vi.fn();
  const { result } = renderHook(() => useShortcutsMenu(close));
  const init = { key: "?", shiftKey: true, keyCode: 229, isComposing: false };
  const { event, preventDefault } = keyEvent(init as KeyboardEventInit);
  expect(result.current.onKey!(event)).toBe(false);
  expect(preventDefault).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(h.over).not.toHaveBeenCalled();
});

it("still opens the keys for a real question-mark press", () => {
  const close = vi.fn();
  const { result } = renderHook(() => useShortcutsMenu(close));
  const { event, preventDefault } = keyEvent({
    key: "?",
    shiftKey: true,
    keyCode: 191,
    isComposing: false,
  });
  expect(result.current.onKey!(event)).toBe(true);
  expect(preventDefault).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
  expect(h.over).toHaveBeenCalledTimes(1);
  expect(h.over).toHaveBeenCalledWith("keys");
});
