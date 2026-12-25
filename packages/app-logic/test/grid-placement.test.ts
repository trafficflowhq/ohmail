/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { floating, intlZones, plainDate, wall, type EventTime, type PlainDate } from "@ohmail/cal-core";
import * as place from "../src/calendar/grid/place.js";
import { timeGridModel, useTimeGrid, type TimeGridInput } from "../src/calendar/grid/model.js";
import type { GridItem } from "../src/calendar/grid/place.js";

const zones = intlZones();
const dayOf = (day: number): PlainDate => plainDate(2026, 1, day);
const event = (id: string, start: EventTime, end: EventTime): GridItem => ({ id, start, end });
const dateEvent = (id: string, from: string, to: string): GridItem => ({
  id,
  start: { kind: "date", value: from },
  end: { kind: "date", value: to },
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the memoised time grid places its events once", () => {
  it("scrolling the window many times places the events once and keeps the model equal to a fresh one", () => {
    const events: GridItem[] = [];
    for (let i = 0; i < 5000; i++) {
      events.push(dateEvent(`entry ${i}`, "20260101", "20260102"));
    }
    const days: readonly PlainDate[] = [dayOf(2)];
    const at = (from: number): TimeGridInput<GridItem> => ({
      events,
      days,
      zone: "UTC",
      zones,
      nowMs: Date.UTC(2026, 0, 2, 8),
      hourPx: 60,
      inView: { from, to: from + 500 },
      picked: null,
      free: false,
    });
    const spy = vi.spyOn(place, "placeDays");
    const { result, rerender } = renderHook(
      ({ input }: { input: TimeGridInput<GridItem> }) => useTimeGrid(input),
      { initialProps: { input: at(0) } },
    );
    let placements = spy.mock.calls.filter((call) => call[0] === events).length;
    for (let i = 0; i < 60; i++) {
      const before = spy.mock.calls.length;
      rerender({ input: at(i) });
      placements += spy.mock.calls.slice(before).filter((call) => call[0] === events).length;
      const fresh = timeGridModel(at(i));
      if (JSON.stringify(result.current) !== JSON.stringify(fresh)) {
        throw new Error(`viewport ${i}: the memoised model differs from a fresh one`);
      }
    }
    expect(placements).toBe(1);
  });

  it("keeps the model equal to a fresh one while picking, clock, days and zone change", () => {
    const seed = 127;
    let state = seed;
    const draw = (n: number): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor((state / 4294967296) * n);
    };
    const morning = event("morning", floating(wall(2026, 1, 2, 10)), floating(wall(2026, 1, 2, 11)));
    const afternoon = event("afternoon", floating(wall(2026, 1, 2, 14)), floating(wall(2026, 1, 2, 15)));
    const firstSet: readonly GridItem[] = [morning, afternoon];
    const twinSet: readonly GridItem[] = [morning, afternoon];
    const single: readonly PlainDate[] = [dayOf(2)];
    const pair: readonly PlainDate[] = [dayOf(2), dayOf(3)];

    interface Walk {
      readonly events: readonly GridItem[];
      readonly days: readonly PlainDate[];
      readonly zone: string;
      readonly nowMs: number;
      readonly picked: PlainDate | null;
      readonly free: boolean;
    }
    const kinds = [
      "picked",
      "clock",
      "free",
      "a new array of events",
      "another set of days",
      "another zone",
    ] as const;
    const isPlacement = (kind: (typeof kinds)[number]): boolean =>
      kind === "a new array of events" || kind === "another set of days" || kind === "another zone";
    const toInput = (walk: Walk, start: number): TimeGridInput<GridItem> => ({
      events: walk.events,
      days: walk.days,
      zone: walk.zone,
      zones,
      nowMs: walk.nowMs,
      hourPx: 60,
      inView: { from: start, to: start + 600 },
      picked: walk.picked,
      free: walk.free,
    });

    let cur: Walk = {
      events: firstSet,
      days: single,
      zone: "UTC",
      nowMs: Date.UTC(2026, 0, 2, 9),
      picked: null,
      free: false,
    };
    const spy = vi.spyOn(place, "placeDays");
    const { result, rerender } = renderHook(
      ({ input }: { input: TimeGridInput<GridItem> }) => useTimeGrid(input),
      { initialProps: { input: toInput(cur, 0) } },
    );
    for (let step = 0; step < 24; step++) {
      const kind = kinds[draw(kinds.length)]!;
      const start = draw(800);
      const next: Walk = { ...cur };
      switch (kind) {
        case "picked":
          next.picked = draw(2) === 0 ? null : dayOf(3);
          break;
        case "clock":
          next.nowMs = Date.UTC(2026, 0, 2, 9) + draw(48) * 60000;
          break;
        case "free":
          next.free = !next.free;
          break;
        case "a new array of events":
          next.events = next.events === firstSet ? twinSet : firstSet;
          break;
        case "another set of days":
          next.days = next.days === single ? pair : single;
          break;
        case "another zone":
          next.zone = next.zone === "UTC" ? "Europe/Zurich" : "UTC";
          break;
      }
      const before = spy.mock.calls.length;
      cur = next;
      rerender({ input: toInput(next, start) });
      const placements = spy.mock.calls.slice(before).filter((call) => call[0] === next.events).length;
      expect({ seed, step, kind, placements }).toEqual({
        seed,
        step,
        kind,
        placements: isPlacement(kind) ? 1 : 0,
      });
      const fresh = timeGridModel(toInput(next, start));
      if (JSON.stringify(result.current) !== JSON.stringify(fresh)) {
        throw new Error(`seed ${seed} step ${step} (${kind}): the memoised model differs from a fresh one`);
      }
    }
  });
});
