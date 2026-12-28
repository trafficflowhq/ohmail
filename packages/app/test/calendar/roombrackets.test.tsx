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
          { record: { id: "room-one", calendarId: "c", place: "Campus:Nord", startsAt: "2026-03-03" } },
          { record: { id: "room-two", calendarId: "c", place: "Bern [204]", startsAt: "2026-03-02" } },
          { record: { id: "inn", calendarId: "c", place: "B&B", startsAt: "2026-03-01" } },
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
const values = (typed: string) => {
  hook();
  return captured.own(typed)[0]!.rows.map((row) => row.value);
};

it("finds a saved room by the word after a colon", () => {
  expect(values("nord")).toEqual(["Campus:Nord"]);
});

it("finds a saved room by the number in brackets", () => {
  expect(values("204")).toEqual(["Bern [204]"]);
});

it("still finds a saved room by the plain word", () => {
  expect(values("bern")).toEqual(["Bern [204]"]);
});

it("keeps a name with an ampersand one word, so it finds no other place", () => {
  expect(values("b&b")).toEqual(["B&B"]);
});
