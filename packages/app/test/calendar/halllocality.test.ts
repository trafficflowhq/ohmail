/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

type Row = { value: string; credit?: string };
type Group = { rows: Row[] };

const captured = vi.hoisted(() => ({
  ask: null as unknown as (text: string, signal: AbortSignal) => Promise<Group[]>,
  own: null as unknown as (typed: string) => { head: string; rows: Row[] }[],
}));

vi.mock("../../src/frame/commands.js", () => {
  const host = {
    engine: {
      store: { entries: () => [{ entity: { id: "c", shown: true, access: "owner" } }] },
      suggestPlaces: vi.fn(async () => ({
        state: "ok",
        credit: "osm",
        places: [
          { kind: "venue", first: "Grand Hall", second: "", country: null, lat: 1, lon: 1 },
          { kind: "venue", first: "Grand Hall", second: "Bern", country: null, lat: 2, lon: 2 },
          { kind: "venue", first: "Grand Hall", second: "Basel", country: null, lat: 3, lon: 3 },
          { kind: "venue", first: "Grand Hall", second: "Bern", country: null, lat: 4, lon: 4 },
        ],
      })),
    },
    wires: {
      calendar: {
        events: () => [
          { record: { id: "e", calendarId: "c", place: "Grand  Hall", startsAt: "2026-01-01" } },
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
      captured.ask = options.ask as typeof captured.ask;
      captured.own = options.own as typeof captured.own;
      return { list: { groups: [] } };
    },
  };
});

import { usePlaceSuggestions } from "../../src/calendar/use-place-suggestions.js";

const hook = () => renderHook(() => usePlaceSuggestions("gra", () => undefined, { phone: false }));

it("keeps only the saved spelling of the hall among own places", () => {
  hook();
  const rows = captured.own("gra")[0]!.rows;
  expect(rows.map((row) => row.value)).toEqual(["Grand  Hall"]);
});

it("keeps halls in other towns beside the saved one", async () => {
  hook();
  let groups: Group[] = [];
  await act(async () => {
    groups = await captured.ask("gra", new AbortController().signal);
  });
  const rows = groups[0]!.rows;
  expect(rows.map((row) => row.value)).toEqual(["Grand Hall, Bern", "Grand Hall, Basel"]);
  expect(rows.map((row) => row.credit)).toEqual(["osm", "osm"]);
});
