/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dayOfIso, readerZones } from "@ohmail/app-logic/calendar";
import type { KeyBinding } from "@ohmail/app-logic/keys";
import { useGridKeys } from "../../src/calendar/use-grid-keys.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import type { Where } from "../../src/calendar/where.js";
import type { Route } from "../../src/frame/contract.js";

const keys = vi.hoisted((): { latest: readonly KeyBinding[] } => ({ latest: [] }));
vi.mock("@ohmail/app-logic/keys", () => ({
  useKeyBindings: (bindings: readonly KeyBinding[]) => (keys.latest = bindings),
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (word: string) => word }));

const ANCHOR = "2026-12-26";
const TODAY = "2026-12-25";
const route: Route = { place: "week", sub: null, open: null, stage: null, words: {} };

// A floating meeting, nine until ten in the morning, on the 26th.
const face = {
  id: "planning hour",
  title: "planning hour",
  ref: { event: "planning hour", occurrence: null, day: ANCHOR },
  start: { kind: "floating", wall: { year: 2026, month: 12, day: 26, hour: 9, minute: 0, second: 0 } },
  end: { kind: "floating", wall: { year: 2026, month: 12, day: 26, hour: 10, minute: 0, second: 0 } },
} as unknown as CalendarEventFace;

const where: Where = {
  place: "week",
  nowMs: 0,
  now: { day: dayOfIso(TODAY)!, minutes: 0 },
  today: TODAY,
  anchorDay: dayOfIso(ANCHOR)!,
  anchor: ANCHOR,
  span: { first: TODAY, last: ANCHOR },
  agenda: { first: TODAY, last: TODAY, days: 1, more: () => undefined, keepAt: () => undefined },
};

function mount(weekdays: boolean) {
  const open = vi.fn();
  const create = vi.fn();
  const view = renderHook(
    ({ weekdays: shown }: { weekdays: boolean }) =>
      useGridKeys({
        where,
        events: [face],
        route,
        keysHere: true,
        zone: "UTC",
        zones: readerZones(),
        open,
        create,
        weekdaysOnly: shown,
      }),
    { initialProps: { weekdays } },
  );
  return { view, open };
}

function press(chord: string) {
  const binding = keys.latest.find((b) => b.chord === chord);
  expect(binding).toBeDefined();
  act(() => binding?.run());
}

afterEach(cleanup);

describe("A Saturday anchor in a Monday-to-Friday week holds no hour keys", () => {
  it("registers nothing while only weekdays have columns", () => {
    const { view } = mount(true);
    expect(keys.latest).toHaveLength(0);
    expect(view.result.current).toBe(null);
  });

  it("takes them again for the same day when weekend columns are shown", () => {
    const { view, open } = mount(true);
    view.rerender({ weekdays: false });
    press("ArrowDown");
    expect(view.result.current).toBe(540);
    press("Enter");
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]?.[0]).toEqual({ event: "planning hour", occurrence: null, day: ANCHOR });
    expect(view.result.current).toBe(null);
  });
});
