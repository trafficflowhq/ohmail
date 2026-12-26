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
          { record: { id: "row-one", calendarId: "c", place: "Zürich\u2011West", startsAt: "2026-03-03" } },
          { record: { id: "row-two", calendarId: "c", place: "Basel\u2014West", startsAt: "2026-03-02" } },
          { record: { id: "row-three", calendarId: "c", place: "Bern-West", startsAt: "2026-03-01" } },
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

it("keeps all three saved dash spellings for one fragment", () => {
  hook();
  const values = captured.own("wes").flatMap((group) => group.rows.map((row) => row.value));
  expect(values).toEqual(["Zürich\u2011West", "Basel\u2014West", "Bern-West"]);
});

it("reads a nonbreaking hyphen in the question as a break", () => {
  hook();
  const rows = captured.own("bern\u2011wes")[0]!.rows;
  expect(rows.map((row) => row.value)).toEqual(["Bern-West"]);
});

it("reads a plain hyphen in the question as a break", () => {
  hook();
  const rows = captured.own("bern-wes")[0]!.rows;
  expect(rows.map((row) => row.value)).toEqual(["Bern-West"]);
});
