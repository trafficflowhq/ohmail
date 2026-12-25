/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  keepOhboxForCalendar,
  takeOhboxAfterCalendar,
  useRouteMemory,
} from "../../src/frame/route-memory.js";
import { fragmentOf } from "../../src/frame/route.js";
import type { Route } from "../../src/frame/contract.js";

const route = (place: Route["place"], open: string | null = null, wholeThread?: true): Route => ({
  place,
  sub: null,
  open,
  stage: null,
  words: {},
  ...(wholeThread === undefined ? {} : { wholeThread }),
});

/** Numbers from a seed (mulberry). */
const numbers = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const HOME = route("ohbox");
const PLACES = ["ohbox", "news", "receipts", "history"] as const;

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe("the open letter survives a walk through mail and calendar", () => {
  it.each([31, 32])("returns to the drawn letter after week, day and a reload (seed %i)", (seed) => {
    const random = numbers(seed);
    for (let trip = 1; trip <= 8; trip += 1) {
      sessionStorage.clear();
      const place = PLACES[Math.floor(random() * PLACES.length)] ?? "ohbox";
      const destination = route(place, `letter-${trip}`, trip % 2 === 1 ? true : undefined);
      const walk = renderHook(({ current }) => useRouteMemory(current, HOME), {
        initialProps: { current: route("action", "old") },
      });
      walk.rerender({ current: destination });

      const week = route("week");
      const day = route("day");
      walk.rerender({ current: week });
      expect(walk.result.current.current.lastMail, `seed ${seed}, trip ${trip}`).toEqual(destination);
      expect(walk.result.current.current.calendarView, `seed ${seed}, trip ${trip}`).toEqual(week);
      walk.rerender({ current: day });
      expect(walk.result.current.current.lastMail, `seed ${seed}, trip ${trip}`).toEqual(destination);
      expect(walk.result.current.current.calendarView, `seed ${seed}, trip ${trip}`).toEqual(day);
      walk.unmount();

      // A reload knows only what session storage kept: the fragment of the departing mail route.
      const reloaded = renderHook(({ current }) => useRouteMemory(current, HOME), {
        initialProps: { current: day },
      });
      const saved = reloaded.result.current.current.lastMail;
      expect(saved, `seed ${seed}, trip ${trip}`).toEqual(destination);
      reloaded.rerender({ current: saved });
      expect(fragmentOf(reloaded.result.current.current.lastMail), `seed ${seed}, trip ${trip}`).toBe(
        fragmentOf(destination),
      );
      reloaded.unmount();
    }

    // The ohbox return scroll belongs to the pair that saved it, once only.
    const fragment = fragmentOf(route("ohbox", "letter-9"));
    const top = 1 + Math.floor(random() * 500);
    keepOhboxForCalendar(fragment, "local", top);
    expect(takeOhboxAfterCalendar(fragment, "local")).toBe(top);
    expect(takeOhboxAfterCalendar(fragment, "local")).toBeNull();
    keepOhboxForCalendar(fragment, "local", top);
    expect(takeOhboxAfterCalendar(fragment, "other")).toBeNull();
  });
});
