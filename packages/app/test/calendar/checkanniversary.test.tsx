/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CalendarActivity } from "../../src/calendar/CalendarActivity.js";

const fixture = vi.hoisted(() => ({ connections: new Map<string, unknown>() }));

vi.mock("../../src/frame/commands.js", async (load) => {
  const { heardNow } = await import("../support/heard-now.js");
  return {
    ...(await load<Record<string, unknown>>()),
    useFrame: () => ({ host: { ...heardNow(), wires: { calendar: {} } } }),
  };
});
vi.mock("../../src/calendar/where.js", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  useSources: () => ({
    events: [],
    connections: fixture.connections,
    calendars: [],
    visible: () => true,
  }),
}));
vi.mock("../../src/calendar/patterns.js", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  useMailPatterns: () => true,
}));
vi.mock("../../src/calendar/check.js", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  useCalendarCheck: () => null,
}));
vi.mock("../../src/calendar/CalendarFirstStep.js", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  useCalendarLoading: () => false,
}));
vi.mock("../../src/text/index.js", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  useText: () => (key: string) => key,
  useTimeZone: () => "UTC",
}));
vi.mock("../../src/frame/SyncActivity.js", async () => {
  const { useState } = await import("react");
  const Toggle = ({ source }: { source: { details: (close: () => void) => ReactNode } }) => {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(!open)}>
          show
        </button>
        {open ? source.details(() => {}) : null}
      </>
    );
  };
  return { SyncActivity: Toggle };
});
vi.mock("../../src/frame/SyncStatus.js", () => ({
  SyncStatus: ({ row }: { row: { age: number | null } }) => (
    <span data-testid="minutes">{Math.floor((row.age ?? 0) / 60_000)}</span>
  ),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  fixture.connections = new Map();
});

const record = {
  id: "one",
  label: "One",
  status: "active",
  errorCode: null,
  lastSyncedAt: "2026-12-27T11:59:01Z",
  nextPollAt: "2026-12-27T12:10:00Z",
};
// Renders closed at noon, opens one second later so the last check is one minute past.
function openAfterSecond() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-27T12:00:00.000Z"));
  fixture.connections = new Map([["one", record]]);
  render(<CalendarActivity />);
  act(() => vi.advanceTimersByTime(1_000));
  fireEvent.click(screen.getByRole("button"));
}

describe("the last check when opening calendar activity", () => {
  it("shows the whole minute once past it when the card opens", () => {
    openAfterSecond();
    expect(screen.getByTestId("minutes").textContent).toBe("1");
  });

  it("turns the minute over on the open card and drops the age when it closes", () => {
    openAfterSecond();
    act(() => vi.advanceTimersByTime(59_999));
    expect(screen.getByTestId("minutes").textContent).toBe("1");
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByTestId("minutes").textContent).toBe("2");
    fireEvent.click(screen.getByRole("button"));
    expect(screen.queryByTestId("minutes")).toBeNull();
  });
});
