/** @vitest-environment jsdom */
/**
 * A declined meeting whose changed answer cannot be verified yet must stay reachable: while declined
 * events are hidden, the unverified change and the still-checking reply remain shown; a settled decline
 * stays hidden.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { intlZones, type ShownOccurrence } from "@ohmail/app-logic/calendar";
import { useFacesLater } from "../../src/calendar/where.js";

vi.mock("@ohmail/app-logic/calendar", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/app-logic/calendar")>();
  const occurrence = (id: string, refusal: ShownOccurrence["writes"]["refusal"]): ShownOccurrence =>
    ({
      record: { id, myAnswer: "declined" },
      calendar: { id: "c" },
      key: id,
      day: "2026-11-16",
      occurrence: {
        start: { kind: "date", year: 2026, month: 11, day: 16 },
        end: { kind: "date", year: 2026, month: 11, day: 17 },
      },
      writes: { refusal },
    }) as unknown as ShownOccurrence;
  const stub = {
    shown: [
      occurrence("changed", "answer_unverified"),
      occurrence("checking", "answer_unconfirmed"),
      occurrence("settled", null),
    ],
    hiddenBusy: [],
    capped: false,
    stoppedBy: [],
  };
  return {
    ...real,
    occurrencesIn: vi.fn(() => stub as unknown as ReturnType<typeof real.occurrencesIn>),
  };
});

vi.mock("../../src/calendar/faces.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/calendar/faces.js")>();
  return {
    ...real,
    faceOf: vi.fn((o: Parameters<typeof real.faceOf>[0]) => ({ id: o.record.id })),
  } as unknown as typeof real;
});
vi.mock("../../src/calendar/own-addresses.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/calendar/own-addresses.js")>();
  return { ...real, useCalendarOwnAddresses: () => null };
});
vi.mock("../../src/calsettings/device.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/calsettings/device.js")>();
  return {
    ...real,
    useCalendarDevice: () =>
      ({ settings: { showDeclined: false } }) as ReturnType<typeof real.useCalendarDevice>,
  };
});

const zones = intlZones();
const ZURICH = "Europe/Zurich";
const SPAN = { first: "2026-01-01", last: "2026-12-31" };
const TODAY = "2026-11-16";

const port = {
  held: () => ({ window: { daysBack: 30, daysAhead: 365, maxRows: 500 }, loaded: [] }),
} as unknown as Parameters<typeof useFacesLater>[0];

type Sources = Parameters<typeof useFacesLater>[1];
const sources = {
  events: [] as readonly never[],
  calendars: [] as readonly never[],
  tones: new Map(),
  connections: new Map(),
  faceWords: {},
} as unknown as Sources;

afterEach(cleanup);

it("keeps a decline whose changed answer is unverified or still checking, and hides the settled one", () => {
  const { result } = renderHook(() => useFacesLater(port, sources, SPAN, TODAY, ZURICH, zones));
  const shown = result.current()?.events;
  expect(shown?.map((event) => event.id)).toEqual(["changed", "checking"]);
});
