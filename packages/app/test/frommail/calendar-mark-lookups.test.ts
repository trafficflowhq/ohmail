/** @vitest-environment jsdom */
/** The calendar mark of a row: one lazy map per draw, so no row scans every event after another. */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CalendarPort } from "@ohmail/app-logic/calendar";
import { useFound } from "../../src/frommail/use-found.js";

const fx = vi.hoisted(() => {
  const plain = Array.from({ length: 100 }, (_, i) => ({ id: `e${i}`, calendarId: `c${i % 7}` }));
  const reads = { count: 0 };
  const events = plain.map((p) => ({
    get record() {
      reads.count += 1;
      return p;
    },
  }));
  const rows = Array.from({ length: 20 }, (_, i) => ({
    id: `row-${i}`,
    alreadyOn: i % 5 === 0 ? null : { event: `e${5 * i}`, occurrence: null, day: "2026-12-26" },
  }));
  return { plain, events, reads, rows };
});

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { engine: { store: { entries: () => [] } } } }),
  useReport: () => () => undefined,
}));
vi.mock("../../src/frame/room.js", () => ({ usePressWhereOn: () => undefined }));
vi.mock("../../src/host/index.js", () => ({ NONE: "none" }));
vi.mock("../../src/text/index.js", () => ({
  useTimeZone: () => "UTC",
  useText: () => (word: string) => word,
}));
vi.mock("../../src/calsettings/device.js", () => ({ useCalendarDevice: () => undefined }));
vi.mock("../../src/calsettings/settings-read.js", () => ({ useCalendarSettings: () => ({ said: null }) }));
vi.mock("../../src/calendar/where.js", () => ({
  useSources: () => ({ events: fx.events, calendars: [], connections: [], tones: new Map() }),
}));
vi.mock("@ohmail/app-logic/calendar/found", () => ({
  foundOf: () => fx.rows,
  targetCalendarOf: () => null,
  foundCalendarsOf: () => [],
  addFound: vi.fn(),
}));

const port = {} as unknown as CalendarPort;

/** The right answer of one row, worked from the plain data only: the getter is never read here. */
function expectedOn(row: { readonly id: string; readonly alreadyOn: { readonly event: string } | null }) {
  if (row.alreadyOn === null) return null;
  return fx.plain.find((p) => p.id === row.alreadyOn?.event)?.calendarId ?? null;
}

function mount() {
  const { result } = renderHook(() => useFound(port));
  const found = result.current;
  if (found === null) throw new Error("no found reading");
  fx.reads.count = 0;
  return found;
}

describe("the calendar mark of a found row", () => {
  it("the whole draw answers each row and reads each event at most once", () => {
    const found = mount();
    const answers = found.rows.map((row) => found.onCalendar(row));
    expect(answers).toEqual(found.rows.map((row) => expectedOn(row)));
    expect(fx.reads.count).toBeLessThanOrEqual(100);
  });

  it("an unlinked row answers before any scan, and a missing event adds nothing", () => {
    const found = mount();
    expect(found.onCalendar(found.rows[0])).toBeNull();
    expect(fx.reads.count).toBe(0);
    expect(
      found.onCalendar({
        ...found.rows[1],
        alreadyOn: { event: "e-missing", occurrence: null, day: "2026-12-26" },
      }),
    ).toBeNull();
    const answers = found.rows.map((row) => found.onCalendar(row));
    expect(answers).toEqual(found.rows.map((row) => expectedOn(row)));
    expect(fx.reads.count).toBeLessThanOrEqual(100);
  });
});
