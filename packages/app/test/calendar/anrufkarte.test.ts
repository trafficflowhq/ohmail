/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

// The frame host is held outside the hook so its identity stays the same on every render.
vi.mock("../../src/frame/commands.js", () => {
  const host = {
    device: { openLink: vi.fn() },
    engine: { store: { entries: () => [] } },
    wires: { calendar: { events: () => [] } },
  };
  return { useFrame: () => ({ host }) };
});

vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (word: string) => word,
  useTimeZone: () => "UTC",
}));

import { useMaps } from "../../src/calendar/use-place-suggestions.js";

it("offers no map action for the call labels of both languages in an English interface", () => {
  expect(renderHook(() => useMaps("Anruf")).result.current).toBeUndefined();
  expect(renderHook(() => useMaps("Videoanruf")).result.current).toBeUndefined();
  expect(renderHook(() => useMaps("Telefon")).result.current).toBeUndefined();
  expect(renderHook(() => useMaps("Call")).result.current).toBeUndefined();
  expect(renderHook(() => useMaps("Phone")).result.current).toBeUndefined();
  expect(renderHook(() => useMaps("Video call")).result.current).toBeUndefined();
  expect(renderHook(() => useMaps("Online")).result.current).toBeUndefined();
});

it("keeps a place that merely begins with a call word", () => {
  const { result } = renderHook(() => useMaps("Telefon Museum"));
  expect(new URL(result.current!.href).searchParams.get("query")).toBe("Telefon Museum");
  expect(new URL(result.current!.href).searchParams.get("query")).not.toBe("Anruf");
});
