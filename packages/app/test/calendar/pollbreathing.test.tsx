/** @vitest-environment jsdom */
/** A temporary retry must not read as an unreachable server: a throttled connection stays quiet, a failing one does not. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CalendarActivity } from "../../src/calendar/CalendarActivity.js";

const fixture = vi.hoisted(() => ({ connections: new Map<string, unknown>(), events: [] as unknown[] }));

vi.mock("../../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../../src/frame/commands.js")>();
  const { heardNow } = await import("../support/heard-now.js");
  return {
    ...real,
    useFrame: (() => ({
      host: { ...heardNow(), wires: { calendar: {} } },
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
  fixture.connections = new Map();
  fixture.events = [];
});

const throttled = () => ({
  id: "one",
  label: "Team",
  status: "active",
  errorCode: "throttled",
  lastSyncedAt: new Date(Date.now() - 60_000).toISOString(),
  nextPollAt: new Date(Date.now() + 300_000).toISOString(),
});

describe("the activity row for a throttled connection", () => {
  it("stays quiet while the provider just throttles the account", () => {
    fixture.connections = new Map([["one", throttled()]]);
    render(<CalendarActivity />);
    expect(screen.getByTestId("issue").textContent).toBe("");
  });

  it("shows the issue once the connection reads failing", () => {
    fixture.connections = new Map([["one", { ...throttled(), status: "failing" }]]);
    render(<CalendarActivity />);
    expect(screen.getByTestId("issue").textContent).toBe("serverUnavailable");
  });
});
