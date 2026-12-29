/** @vitest-environment jsdom */
/**
 * A wording change must not expand the year again: occurrences are worked out once from the records, and new
 * words remake the faces on those same occurrences. New records expand again.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { intlZones, occurrencesIn } from "@ohmail/app-logic/calendar";
import { useFacesLater } from "../../src/calendar/where.js";

vi.mock("@ohmail/app-logic/calendar", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/app-logic/calendar")>();
  const day = { kind: "date", year: 2026, month: 3, day: 2 };
  const one = {
    calendar: { id: "c" },
    record: { id: "e" },
    key: "k",
    day: "2026-03-02",
    occurrence: { start: day, end: { ...day, day: 3 } },
  };
  const stub = { shown: [one], hiddenBusy: [], capped: false, stoppedBy: [] };
  return {
    ...real,
    occurrencesIn: vi.fn(() => stub as unknown as ReturnType<typeof real.occurrencesIn>),
  };
});

vi.mock("../../src/calendar/faces.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/calendar/faces.js")>();
  return {
    ...real,
    faceOf: vi.fn((...args: Parameters<typeof real.faceOf>) => ({
      title: args[2].notSaved,
    })) as typeof real.faceOf,
  };
});
vi.mock("../../src/calendar/own-addresses.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/calendar/own-addresses.js")>();
  return { ...real, useCalendarOwnAddresses: () => null };
});
vi.mock("../../src/calsettings/device.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/calsettings/device.js")>();
  return { ...real, useCalendarDevice: () => null };
});

const work = vi.mocked(occurrencesIn);
const zones = intlZones();
const ZURICH = "Europe/Zurich";
const SPAN = { first: "2026-01-01", last: "2026-12-31" };
const TODAY = "2026-11-16";
/** The year is worked out month by month. */
const MONTHS = 12;

const port = {
  held: () => ({ window: { daysBack: 30, daysAhead: 365, maxRows: 500 }, loaded: [] }),
} as unknown as Parameters<typeof useFacesLater>[0];

const events: readonly never[] = [];
const calendars: readonly never[] = [];

type Sources = Parameters<typeof useFacesLater>[1];
function sourcesWith(notSaved: string, list: readonly never[] = events): Sources {
  return {
    events: list,
    calendars,
    tones: new Map(),
    connections: new Map(),
    faceWords: { notSaved },
  } as unknown as Sources;
}

let current: Sources = sourcesWith("Not saved");

function mount() {
  return renderHook(() => useFacesLater(port, current, SPAN, TODAY, ZURICH, zones));
}

beforeEach(() => {
  vi.clearAllMocks();
  current = sourcesWith("Not saved");
});
afterEach(cleanup);

it("remakes the faces from new words on one expansion", () => {
  const { result, rerender } = mount();
  expect(work).not.toHaveBeenCalled();
  const first = result.current();
  expect(work).toHaveBeenCalledTimes(MONTHS);
  expect(first?.events[0]?.title).toBe("Not saved");
  current = { ...current, faceWords: { notSaved: "Nicht gespeichert" } } as unknown as Sources;
  rerender();
  const again = result.current();
  expect(again?.events[0]?.title).toBe("Nicht gespeichert");
  expect(work).toHaveBeenCalledTimes(MONTHS);
});

it("expands again when the events change, and keeps that answer", () => {
  const { result, rerender } = mount();
  expect(result.current()).toBeTruthy();
  expect(work).toHaveBeenCalledTimes(MONTHS);
  current = { ...current, events: [...current.events] };
  rerender();
  expect(result.current()).toBeTruthy();
  expect(work).toHaveBeenCalledTimes(2 * MONTHS);
  const twice = result.current();
  expect(result.current()).toBe(twice);
  expect(work).toHaveBeenCalledTimes(2 * MONTHS);
});
