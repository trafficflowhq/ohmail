/** @vitest-environment jsdom */
/**
 * OPENING MAIL SEARCH WORKS NO CALENDAR OUT: the hook answers no calendar answer while Search opens, the calendar is
 * read a moment later in a quiet moment or by the first word, and a host with no calendar gets no answer at all.
 * The work is counted on the function that works occurrences out of the mirror's records.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { OhmailEngine } from "@ohmail/client-engine";
import { calendarReader } from "../support/calendar-reader.js";
import type {
  CalendarConnectionRecord,
  CalendarEventRecord,
  CalendarPort,
  CalendarRecord,
  CalendarSettingsWire,
} from "@ohmail/app-logic/calendar";
import { occurrencesIn } from "@ohmail/app-logic/calendar";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import calmailEn from "../../messages/calmail.en.json" with { type: "json" };
import calsettingsEn from "../../messages/calsettings.en.json" with { type: "json" };
import eventEn from "../../messages/event.en.json" with { type: "json" };
import { CalendarSettingsScope } from "../../src/calsettings/settings-read.js";
import { useCalendarMatches } from "../../src/calendar/mail-search.js";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { NONE } from "../../src/host/index.js";
import type { SearchBeside } from "../../src/search/beside.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { fakeHost, SEAM_AT_REST } from "../support/fake-host.js";

vi.mock("@ohmail/app-logic/calendar", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/app-logic/calendar")>();
  return { ...real, occurrencesIn: vi.fn(real.occurrencesIn) };
});

/** Every time the hook works the span's occurrences out of the mirror. */
const worked = vi.mocked(occurrencesIn);
/** The span is worked out month by month: every month of it once, however often the search asks. */
function expectEachMonthOnce(): void {
  const months = worked.mock.calls.map(([{ query }]) => `${query.from.year}-${query.from.month}`);
  expect(months.length).toBeGreaterThan(0);
  expect(new Set(months).size).toBe(months.length);
}

const ZURICH = "Europe/Zurich";
const UPDATED = "2026-11-01T08:00:00.000Z";

const WORDS = {
  ...calendarEn,
  ...calmailEn,
  ...calsettingsEn,
  ...eventEn,
} as unknown as Messages;

const connection: CalendarConnectionRecord = {
  id: "conn-1",
  provider: "google",
  label: "Studio",
  status: "active",
  errorCode: null,
  grantMailboxId: null,
  serverHost: null,
  consentedAt: UPDATED,
  lastSyncedAt: UPDATED,
  createdAt: UPDATED,
  updatedAt: UPDATED,
};
const studio: CalendarRecord = {
  id: "cal-1",
  connectionId: "conn-1",
  name: "Studio",
  color: "#3366cc",
  access: "owner",
  shown: true,
  timeZone: ZURICH,
  window: null,
  defaultAlarms: [],
  lastSyncedAt: null,
  errorCode: null,
  updatedAt: UPDATED,
};
function event(id: string, title: string, dayStamp: string): CalendarEventRecord {
  return {
    id,
    calendarId: "cal-1",
    uid: `${id}@studio.test`,
    recurrenceId: "",
    thisAndFuture: false,
    sequence: 0,
    status: "confirmed",
    title,
    notes: null,
    place: null,
    callLink: null,
    start: { kind: "zoned", value: `${dayStamp}T090000`, zone: ZURICH },
    end: { kind: "zoned", value: `${dayStamp}T093000`, zone: ZURICH },
    duration: null,
    startsAt: UPDATED,
    endsAt: UPDATED,
    occurrenceAt: null,
    repeat: null,
    busy: true,
    private: false,
    organizer: null,
    myAnswer: null,
    heldBack: false,
    invitees: [],
    alarms: [],
    cut: false,
    writes: [],
    updatedAt: UPDATED,
  };
}

/**
 * A mirror as far as the calendar's readings reach one: the records by kind, a version that moves with every change.
 * The port reads the same records; the settings answer through the port's own promise, as the account's do.
 */
function mirror(enabledAt: string | null = UPDATED) {
  const kinds = new Map<string, Map<string, unknown>>();
  const heard = new Set<() => void>();
  let version = 0;
  const settings: CalendarSettingsWire = {
    enabledAt,
    secondZone: null,
    weekNumbers: false,
    dayFromMinute: null,
    dayToMinute: null,
    newEventsCalendarId: null,
  };
  const entries = (type: string) => [...(kinds.get(type)?.values() ?? [])].map((entity) => ({ entity }));
  const subscribe = (listener: () => void) => {
    heard.add(listener);
    return () => {
      heard.delete(listener);
    };
  };
  const reader = calendarReader(() => version);
  const engine = {
    ...SEAM_AT_REST,
    store: { entries, get: (type: string, id: string) => kinds.get(type)?.get(id) },
    subscribe,
    read: () => reader,
  } as unknown as OhmailEngine;
  const port: CalendarPort = {
    newId: () => "new",
    press: () => new Promise(() => undefined),
    flush: async () => undefined,
    verdict: () => null,
    events: () =>
      entries("calendar_event").map(({ entity }) => ({
        record: entity as CalendarEventRecord,
        waiting: null,
        refusal: null,
        refusedWriteId: null,
      })),
    settings: async () => settings,
    held: () => ({ window: { daysBack: 30, daysAhead: 365, maxRows: 5000 }, loaded: [] }),
    load: "none",
    version: () => version,
    subscribe,
  };
  const put = (type: string, id: string, entity: unknown) => {
    const kind = kinds.get(type) ?? new Map<string, unknown>();
    kinds.set(type, kind);
    if (entity === null) kind.delete(id);
    else kind.set(id, entity);
    version += 1;
    for (const listener of [...heard]) listener();
  };
  return { engine, port, put };
}

/** What the hook answers, as the frame hands it the host and the settings scope. */
function mount(engine: OhmailEngine, port: CalendarPort | null) {
  const seen: { answer: SearchBeside["events"] } = { answer: NONE };
  function Probe() {
    seen.answer = useCalendarMatches();
    return null;
  }
  const made = fakeHost({
    engine,
    service: "managed",
    scope: "acct-1",
    ...(port === null ? {} : { wires: { calendar: port } }),
  });
  render(
    <FrameContext.Provider
      value={{ api: { host: made.host, commands: { go: () => undefined } } } as unknown as FrameInner}
    >
      <TextProvider locale="en" messages={WORDS} timeZone={ZURICH}>
        {port === null ? (
          <Probe />
        ) : (
          <CalendarSettingsScope port={port} setup="none">
            <Probe />
          </CalendarSettingsScope>
        )}
      </TextProvider>
    </FrameContext.Provider>,
  );
  return seen;
}

/** Search, opened: the mirror holds one account with one event, and the settings have answered. */
async function openSearch(enabledAt: string | null = UPDATED, withPort = true) {
  const world = mirror(enabledAt);
  world.put("calendar_connection", connection.id, connection);
  world.put("calendar", studio.id, studio);
  world.put("calendar_event", "dentist", event("dentist", "Dentist", "20261117"));
  const seen = mount(world.engine, withPort ? world.port : null);
  // The account's settings answer through the port's own promise; the hook reads them once they land.
  await act(async () => undefined);
  return {
    ...world,
    answer: () => seen.answer,
    match: (text: string) => (typeof seen.answer === "function" ? seen.answer(text) : null),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 16, 9));
  vi.clearAllMocks();
  onTestFinished(() => {
    vi.useRealTimers();
  });
});
afterEach(cleanup);

describe("opening Search works no calendar out", () => {
  it("opening Search works no event out", async () => {
    await openSearch();
    act(() => vi.advanceTimersByTime(299));
    expect(worked).toHaveBeenCalledTimes(0);
  });

  it("an empty search asks nothing", async () => {
    const search = await openSearch();
    expect(search.match("")).toBeNull();
    expect(search.match("   ")).toBeNull();
    expect(worked).toHaveBeenCalledTimes(0);
  });

  it("the first word works them out once", async () => {
    const search = await openSearch();
    const found = search.match("dentist");
    expect(found?.count).toBe(1);
    expectEachMonthOnce();
    expect(search.match("kiln")).toBeNull();
    expectEachMonthOnce();
  });

  it("a quiet moment does it before anybody types", async () => {
    const search = await openSearch();
    act(() => vi.advanceTimersByTime(300));
    // jsdom has no idle callback: the deferred derivation settles on one more timer tick.
    act(() => vi.advanceTimersByTime(1));
    expectEachMonthOnce();
    expect(search.match("dentist")?.count).toBe(1);
    expectEachMonthOnce();
  });

  it("closing Search in between asks nothing", async () => {
    await openSearch();
    act(() => vi.advanceTimersByTime(100));
    cleanup();
    act(() => vi.advanceTimersByTime(1_000));
    expect(worked).toHaveBeenCalledTimes(0);
  });

  it("without a calendar there is no answer", async () => {
    const search = await openSearch(UPDATED, false);
    expect(search.answer()).toBe(NONE);
    expect(worked).toHaveBeenCalledTimes(0);
  });
});
