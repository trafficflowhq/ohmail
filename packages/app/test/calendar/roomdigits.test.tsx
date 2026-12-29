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
    engine: {
      store: { entries: () => [{ entity: { id: "c", shown: true, access: "owner" } }] },
    },
    wires: {
      calendar: {
        events: () => [
          { record: { id: "row-one", calendarId: "c", place: "Room #204", startsAt: "2026-12-28" } },
          {
            record: {
              id: "row-two",
              calendarId: "c",
              place: "Raum \u201EAlpen\u201C",
              startsAt: "2026-12-29",
            },
          },
          { record: { id: "row-three", calendarId: "c", place: "B&B Zurich", startsAt: "2026-12-30" } },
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

import { usePlaceSuggestions } from "../../src/calendar/use-place-suggestions.js";

const hook = () => renderHook(() => usePlaceSuggestions("", () => undefined, { phone: false }));

const values = (query: string) => {
  hook();
  return captured.own(query).flatMap((group) => group.rows.map((row) => row.value));
};

it("finds a room by its number behind a hash", () => {
  expect(values("204")).toEqual(["Room #204"]);
});

it("finds a room name through a quoted prefix", () => {
  expect(values("alp")).toEqual(["Raum \u201EAlpen\u201C"]);
});

it("keeps an ampersand name together as one word", () => {
  expect(values("b&b")).toEqual(["B&B Zurich"]);
});
