/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

type Row = { value: string };

const captured = vi.hoisted(() => ({
  own: null as unknown as (typed: string) => { head: string; rows: Row[] }[],
}));

// The frame host is held outside the hook so its identity stays the same on every render.
vi.mock("../../src/frame/commands.js", () => {
  const host = {
    device: { openLink: vi.fn() },
    engine: {
      store: { entries: () => [{ entity: { id: "c", shown: true, access: "owner" } }] },
    },
    wires: {
      calendar: {
        events: () => [
          { record: { id: "row-one", calendarId: "c", place: "Video  call", startsAt: "2026-12-12" } },
          { record: { id: "row-two", calendarId: "c", place: "VIDEO\u00a0CALL", startsAt: "2026-12-12" } },
          { record: { id: "row-three", calendarId: "c", place: "Video call", startsAt: "2026-12-12" } },
          { record: { id: "row-four", calendarId: "c", place: "Video  Hall", startsAt: "2026-12-12" } },
        ],
      },
    },
  };
  return { useFrame: () => ({ host }) };
});

vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (word: string) => word,
  useTimeZone: () => "UTC",
}));

vi.mock("@ohmail/ui/base", async (load) => {
  const real = await load<typeof import("@ohmail/ui/base")>();
  return {
    ...real,
    useSuggestions: (options: Record<string, unknown>) => {
      captured.own = options.own as typeof captured.own;
      return { list: { groups: [] } };
    },
  };
});

import { useMaps, usePlaceSuggestions } from "../../src/calendar/use-place-suggestions.js";

it("leaves the video call spellings out of the saved places", () => {
  renderHook(() => usePlaceSuggestions("", () => undefined, { phone: false }));
  const rows = captured.own("vid")[0]!.rows;
  expect(rows.map((row) => row.value)).toEqual(["Video  Hall"]);
});

it("offers a map action only for the real place", () => {
  expect(renderHook(() => useMaps("Video  call")).result.current).toBeUndefined();
  expect(renderHook(() => useMaps("VIDEO\u00a0CALL")).result.current).toBeUndefined();
  expect(renderHook(() => useMaps("Video call")).result.current).toBeUndefined();
  const { result } = renderHook(() => useMaps("Video  Hall"));
  expect(new URL(result.current!.href).searchParams.get("query")).toBe("Video  Hall");
});
