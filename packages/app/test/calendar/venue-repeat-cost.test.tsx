/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

type Row = { value: string };
type Fixture = {
  record: { id: string; calendarId: string; place: string; startsAt: string; callLink?: string };
};

const captured = vi.hoisted(() => ({
  own: null as unknown as (typed: string) => { head: string; rows: Row[] }[],
}));

const records = vi.hoisted(() => [
  ...["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth"].map((name, index) => ({
    record: {
      id: name,
      calendarId: "c",
      place: "Grand Hall",
      startsAt: new Date(Date.UTC(2026, 0, index + 1, 9)).toISOString(),
    },
  })),
  {
    record: {
      id: "later",
      calendarId: "c",
      place: "Grand Harbour",
      startsAt: new Date(Date.UTC(2026, 0, 9, 9)).toISOString(),
    },
  },
]) satisfies Fixture[];

vi.mock("../../src/frame/commands.js", () => {
  const host = {
    engine: { store: { entries: () => [{ entity: { id: "c", shown: true, access: "owner" } }] } },
    wires: { calendar: { events: () => records } },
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

const callOwn = (typed: string) => {
  renderHook(() => usePlaceSuggestions(null, () => undefined, { phone: false }));
  return captured.own(typed)[0]!.rows;
};

// Count normalize calls on one exact string; the real implementation keeps running.
const countNormalize = (target: string, run: () => void) => {
  const real = String.prototype.normalize;
  let calls = 0;
  const spy = vi.spyOn(String.prototype, "normalize").mockImplementation(function (this: String) {
    if (this.toString() === target) calls += 1;
    return real.call(this);
  });
  try {
    run();
  } finally {
    spy.mockRestore();
  }
  return calls;
};

it("normalizes the repeated venue once per query word plus the key", () => {
  const before = countNormalize("grand hall", () => {
    expect(callOwn("grand ha")).toHaveLength(2);
  });
  expect(before).toBeLessThanOrEqual(3);
});

it("ranks the frequent venue ahead of the newer single one", () => {
  expect(callOwn("grand ha").map((row) => row.value)).toEqual(["Grand Hall", "Grand Harbour"]);
});

it("still offers the venue when the first record is a call link", () => {
  records[0]!.record.callLink = "Grand Hall";
  try {
    expect(callOwn("grand ha").map((row) => row.value)).toEqual(["Grand Hall", "Grand Harbour"]);
  } finally {
    delete records[0]!.record.callLink;
  }
});
