/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ locale: "en" as string, requests: 0 }));
const captured = vi.hoisted(() => ({
  ask: null as unknown as (text: string, signal: AbortSignal) => Promise<unknown[]>,
}));

vi.mock("../../src/frame/commands.js", () => {
  const suggestPlaces = vi.fn(async () => {
    mock.requests += 1;
    return { state: "offline" };
  });
  const host = {
    engine: {
      store: { entries: () => [] },
      suggestPlaces,
    },
    wires: { calendar: { events: () => [] } },
  };
  return { useFrame: () => ({ host }) };
});

vi.mock("../../src/text/index.js", () => ({
  useLocale: () => mock.locale,
  useText: () => (word: string) => word,
  useTimeZone: () => "UTC",
}));

vi.mock("@ohmail/ui/base", async (load) => {
  const real = await load<typeof import("@ohmail/ui/base")>();
  return {
    ...real,
    useSuggestions: (options: Record<string, unknown>) => {
      captured.ask = options.ask as typeof captured.ask;
      return { list: { groups: [] } };
    },
  };
});

import { usePlaceSuggestions } from "../../src/calendar/use-place-suggestions.js";

it("clears a failed place lookup when the calendar changes language", async () => {
  const view = renderHook(() => usePlaceSuggestions("gra", () => undefined, { phone: false }));
  await act(async () => {
    await expect(captured.ask("gra", new AbortController().signal)).rejects.toThrow("No place suggestions");
  });
  view.rerender();
  expect(view.result.current.unavailable).toBe(true);

  mock.locale = "de";
  view.rerender();
  expect(view.result.current.unavailable).toBe(false);
  expect(mock.requests).toBe(1);
});
