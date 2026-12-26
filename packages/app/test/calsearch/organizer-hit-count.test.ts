/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCalendarMatches } from "../../src/calendar/mail-search.js";

/** The workshop event of the sixteenth of November: an all-day one whose organizer letter changed it. */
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
  let made: { events: unknown[] } | null = null;
  return { face, go, facesLater: () => (made ??= { events: [face] }) };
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
  useFacesLater: () => world.facesLater,
}));

afterEach(cleanup);

function matcher() {
  const { result } = renderHook(() => useCalendarMatches());
  const match = result.current;
  if (typeof match !== "function") throw new Error("no calendar match at all");
  return { match };
}

describe("the mail search count is what opening the calendar shows", () => {
  it("Hangar links nowhere, the organizer's letter word links once", () => {
    const { match } = matcher();
    expect(match("Hangar")).toBeNull();
    const found = match("organizer");
    expect(found?.count).toBe(1);
    found?.open();
    expect(world.go).toHaveBeenCalledWith({ place: "calsearch", words: { q: "organizer" } });
  });

  it("the plain title still counts one and the face keeps its second", () => {
    const { match } = matcher();
    expect(match("Workshop")?.count).toBe(1);
    expect(world.face.second).toBe("Hangar");
  });
});
