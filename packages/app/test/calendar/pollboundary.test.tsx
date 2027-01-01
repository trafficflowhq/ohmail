/** @vitest-environment jsdom */
/** THE OVERDUE NOTICE IN THE ACTIVITY ROW: past its grace a scheduled check shows its issue the moment the deadline falls. */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CalendarActivity } from "../../src/calendar/CalendarActivity.js";

const fixture = vi.hoisted(() => ({ connections: new Map<string, unknown>(), events: [] as unknown[] }));

vi.mock("../../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../../src/frame/commands.js")>();
  const { heardNow } = await import("../support/heard-now.js");
  return {
    ...real,
    useFrame: (() => ({
      host: {
        ...heardNow(),
        wires: { calendar: {} },
      },
    })) as unknown as typeof real.useFrame,
  };
});

vi.mock("../../src/calendar/where.js", async (load) => {
  const real = await load<typeof import("../../src/calendar/where.js")>();
  return {
    ...real,
    useSources: (() => ({
      events: fixture.events,
      connections: fixture.connections,
      calendars: [],
      visible: () => true,
    })) as unknown as typeof real.useSources,
  };
});

vi.mock("../../src/calendar/patterns.js", async (load) => {
  const real = await load<typeof import("../../src/calendar/patterns.js")>();
  return { ...real, useMailPatterns: (() => true) as unknown as typeof real.useMailPatterns };
});

vi.mock("../../src/calendar/check.js", async (load) => {
  const real = await load<typeof import("../../src/calendar/check.js")>();
  return { ...real, useCalendarCheck: (() => null) as unknown as typeof real.useCalendarCheck };
});

vi.mock("../../src/calendar/CalendarFirstStep.js", async (load) => {
  const real = await load<typeof import("../../src/calendar/CalendarFirstStep.js")>();
  return { ...real, useCalendarLoading: (() => false) as unknown as typeof real.useCalendarLoading };
});

vi.mock("../../src/text/index.js", async (load) => {
  const real = await load<typeof import("../../src/text/index.js")>();
  const identity = (key: string) => key;
  return {
    ...real,
    useText: (() => identity) as unknown as typeof real.useText,
    useTimeZone: (() => "UTC") as unknown as typeof real.useTimeZone,
  };
});

vi.mock("../../src/frame/SyncActivity.js", () => ({
  SyncActivity: (props: { source: { issue?: string } }) => (
    <span data-testid="issue">{props.source.issue ?? ""}</span>
  ),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  fixture.connections = new Map();
  fixture.events = [];
});

const pastDue = {
  id: "one",
  label: "One",
  status: "active",
  errorCode: null,
  lastSyncedAt: "2026-12-26T11:00:00.000Z",
  nextPollAt: "2026-12-26T11:30:00.999Z",
};

describe("the overdue notice in the activity row", () => {
  it("shows the issue the millisecond the check deadline falls", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T12:00:00.000Z"));
    fixture.connections = new Map([["one", pastDue]]);
    render(<CalendarActivity />);
    expect(screen.getByTestId("issue").textContent).toBe("");
    vi.advanceTimersByTime(999);
    expect(screen.getByTestId("issue").textContent).toBe("");
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByTestId("issue").textContent).toBe("serverUnavailable");
  });

  it("stays quiet when the last sync is not before the scheduled poll", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T12:00:00.000Z"));
    fixture.connections = new Map([["one", { ...pastDue, lastSyncedAt: "2026-12-26T11:30:00.999Z" }]]);
    render(<CalendarActivity />);
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByTestId("issue").textContent).toBe("");
  });
});
