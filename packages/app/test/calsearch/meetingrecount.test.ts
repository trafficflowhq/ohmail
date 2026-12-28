/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findCalendarEvents } from "../../src/calsearch/find.js";
import { useCalendarMatches } from "../../src/calendar/mail-search.js";

/** One all-day Workshop in mid-November, as the calendar draws it. */
const world = vi.hoisted(() => {
  const face = {
    id: "a",
    title: "Workshop",
    second: "Hangar",
    people: [],
    notes: null,
    start: { kind: "date", year: 2026, month: 11, day: 16 },
    end: { kind: "date", year: 2026, month: 11, day: 17 },
    letter: { id: "l", cancelled: false, text: "Changed by the organizer" },
  };
  const go = vi.fn();
  let faces: () => { events: unknown[] } = () => ({ events: [face] });
  return {
    go,
    current: () => faces,
    replace: (next: () => { events: unknown[] }) => {
      faces = next;
    },
    reset: () => {
      faces = () => ({ events: [face] });
    },
  };
});

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: { wires: { calendar: { held: () => ({ window: { daysBack: 30 } }) } } },
    commands: { go: world.go },
  }),
}));
vi.mock("../../src/calsettings/settings-read.js", () => ({
  useSharedCalendarSettings: () => ({ said: { enabledAt: "2026-11-01" } }),
}));
vi.mock("../../src/text/index.js", () => ({ useTimeZone: () => "UTC" }));
vi.mock("../../src/calendar/where.js", () => ({
  useNow: () => Date.UTC(2026, 10, 16, 12),
  useSources: () => ({}),
  calendarSearchSpan: () => ({}),
  useFacesLater: () => world.current(),
}));
vi.mock("../../src/calsearch/find.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/calsearch/find.js")>();
  return { ...actual, findCalendarEvents: vi.fn(actual.findCalendarEvents) };
});

beforeEach(() => {
  vi.clearAllMocks();
  world.reset();
});
afterEach(cleanup);

function render() {
  const view = renderHook(() => useCalendarMatches());
  const ask = (text: string) => {
    const match = view.result.current;
    if (typeof match !== "function") throw new Error("no calendar match at all");
    return match(text);
  };
  return { rerender: view.rerender, ask };
}

describe("the same words count from the saved answer", () => {
  it("the same words answer from the saved count, once per different words", () => {
    const { ask } = render();
    const answers = [ask("Workshop"), ask("Workshop"), ask("bicycle"), ask("bicycle"), ask("Workshop")];
    expect(answers.map((answer) => answer?.count ?? null)).toEqual([1, 1, null, null, 1]);
    expect(vi.mocked(findCalendarEvents)).toHaveBeenCalledTimes(3);
    answers[1]?.open();
    expect(world.go).toHaveBeenCalledWith({ place: "calsearch", words: { q: "Workshop" } });
  });

  it("a new set of faces starts empty, and blank words scan nothing", () => {
    const { rerender, ask } = render();
    ask("Workshop");
    ask("Workshop");
    ask("bicycle");
    ask("bicycle");
    ask("Workshop");
    world.replace(() => ({ events: [] }));
    rerender();
    expect(ask("Workshop")).toBeNull();
    expect(vi.mocked(findCalendarEvents)).toHaveBeenCalledTimes(4);
    expect(ask("   ")).toBeNull();
    expect(vi.mocked(findCalendarEvents)).toHaveBeenCalledTimes(4);
  });
});
