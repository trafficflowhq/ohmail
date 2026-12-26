/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readerZones } from "@ohmail/app-logic/calendar";
import * as findModule from "../../src/calsearch/find.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { useEventBrowse } from "../../src/calendar/use-event-browse.js";
const mock = vi.hoisted(() => ({
  bindings: [] as { chord: string; group: string; run: (event: KeyboardEvent) => void }[],
  go: vi.fn(),
  event: vi.fn(),
}));
vi.mock("@ohmail/app-logic/keys", () => ({
  useKeyBindings: (bindings: typeof mock.bindings, group: string) => {
    for (const b of bindings) mock.bindings.push({ ...b, group });
  },
}));
vi.mock("../../src/calendar/patterns.js", () => ({ useMailPatterns: () => true }));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ commands: { go: mock.go, event: mock.event } }),
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
afterEach(() => {
  cleanup();
  mock.bindings.length = 0;
  vi.restoreAllMocks();
});
const DAY = ["2026-11-16", "2026-11-17", "2026-11-18"];
const ID = ["a", "b", "c"];
const zones = readerZones();
function makeEvents(titles: string[]) {
  return titles.map((title, i) => ({
    id: ID[i],
    title,
    people: [],
    start: { kind: "date", year: 2026, month: 11, day: 16 + i },
    end: { kind: "date", year: 2026, month: 11, day: 17 + i },
    second: null,
    notes: null,
    ref: { event: ID[i], occurrence: null, day: DAY[i] },
  })) as unknown as CalendarEventFace[];
}
const events = makeEvents(["Workshop", "Lunch", "Workshop"]);
const workshopEverywhere = makeEvents(["Workshop", "Workshop", "Workshop"]);
type Props = Parameters<typeof useEventBrowse>[0];
function input(open: string | null, words = { q: "Workshop" }, ev = events) {
  return {
    where: { place: "calsearch", today: DAY[0] },
    route: { place: "calsearch", sub: null, open, stage: null, words },
    keysHere: true,
    zone: "UTC",
    zones,
    events: ev,
    panelOn: false,
  } as unknown as Props;
}
function press(chord: string) {
  const binding = mock.bindings.find((b) => b.group === "view" && b.chord === chord);
  expect(binding).toBeDefined();
  binding?.run(new KeyboardEvent("keydown", { key: chord }));
}
describe("walking the search results", () => {
  function mount(props: Props) {
    const view = renderHook((p: Props) => useEventBrowse(p), { initialProps: props });
    return (next: Props) => {
      mock.event.mockClear();
      mock.bindings.length = 0;
      view.rerender(next);
    };
  }
  it("one search carries every step while the events and the words stay the same", () => {
    const search = vi.spyOn(findModule, "findCalendarEvents");
    const again = mount(input("a"));
    expect(search).not.toHaveBeenCalled();
    press("j");
    expect(mock.event).toHaveBeenCalledWith(events[2].ref);
    again(input("c"));
    press("k");
    expect(mock.event).toHaveBeenCalledWith(events[0].ref);
    again(input("c"));
    press("j");
    expect(mock.event).not.toHaveBeenCalled();
    expect(search).toHaveBeenCalledTimes(1);
  });
  it("searches again only when the events or the words change", () => {
    const search = vi.spyOn(findModule, "findCalendarEvents");
    const again = mount(input("a"));
    press("j");
    expect(mock.event).toHaveBeenCalledWith(events[2].ref);
    again(input("a", undefined, workshopEverywhere));
    press("j");
    expect(mock.event).toHaveBeenCalledWith(workshopEverywhere[1].ref);
    expect(search).toHaveBeenCalledTimes(2);
    again(input("a", { q: "Lunch" }, workshopEverywhere));
    press("j");
    expect(mock.event).not.toHaveBeenCalled();
    expect(search).toHaveBeenCalledTimes(3);
  });
});
