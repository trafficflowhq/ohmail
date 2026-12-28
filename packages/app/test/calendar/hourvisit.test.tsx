/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readerZones } from "@ohmail/app-logic/calendar";
import type { KeyBinding } from "@ohmail/app-logic/keys";
import { useGridKeys } from "../../src/calendar/use-grid-keys.js";
import type { Where } from "../../src/calendar/where.js";
import type { Route } from "../../src/frame/contract.js";

const keys = vi.hoisted((): { latest: readonly KeyBinding[] } => ({ latest: [] }));
vi.mock("@ohmail/app-logic/keys", () => ({
  useKeyBindings: (bindings: readonly KeyBinding[]) => {
    keys.latest = bindings;
  },
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (word: string) => word }));

const FIRST_DAY = "2026-12-28";
const NEXT_DAY = "2026-12-29";

function mount(day: string) {
  const open = vi.fn();
  return renderHook(
    ({ anchor }: { anchor: string }) =>
      useGridKeys({
        where: {
          place: "day",
          now: { day: { kind: "date", year: 2026, month: 11, day: 28 }, minutes: 830 },
          today: FIRST_DAY,
          anchor,
        } as unknown as Where,
        events: [],
        route: { place: "day", sub: anchor, open: null, stage: null, words: {} } as Route,
        keysHere: true,
        zone: "UTC",
        zones: readerZones(),
        open,
        create: null,
      }),
    { initialProps: { anchor: day } },
  );
}

function press(chord: string) {
  const binding = keys.latest.find((b) => b.chord === chord);
  expect(binding).toBeDefined();
  act(() => {
    binding?.run();
  });
}

function hasEnter() {
  return keys.latest.some((b) => b.chord === "Enter");
}

afterEach(cleanup);

describe("leaving the day and coming back clears the old hour pick", () => {
  it("keeps the pick and Enter through a rerender on the same day", () => {
    const view = mount(FIRST_DAY);
    press("ArrowDown");
    press("ArrowDown");
    expect(view.result.current).toBe(840);
    view.rerender({ anchor: FIRST_DAY });
    expect(view.result.current).toBe(840);
    expect(hasEnter()).toBe(true);
  });

  it("drops the pick on a changed day and does not rearm it on the way back", () => {
    const view = mount(FIRST_DAY);
    press("ArrowDown");
    press("ArrowDown");
    view.rerender({ anchor: NEXT_DAY });
    expect(view.result.current).toBe(null);
    expect(hasEnter()).toBe(false);
    view.rerender({ anchor: FIRST_DAY });
    expect(view.result.current).toBe(null);
    expect(hasEnter()).toBe(false);
    press("ArrowDown");
    expect(view.result.current).toBe(780);
  });
});
