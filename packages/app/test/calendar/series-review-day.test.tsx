/** @vitest-environment jsdom */
import type { ReactElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CalendarActivity } from "../../src/calendar/CalendarActivity.js";
const fixture = vi.hoisted(() => ({ events: [] as unknown[], go: vi.fn() }));
vi.mock("../../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../../src/frame/commands.js")>();
  const { heardNow } = await import("../support/heard-now.js");
  const frame = () => ({ host: { ...heardNow(), wires: { calendar: {} } }, commands: { go: fixture.go } });
  return { ...real, useFrame: frame as unknown as typeof real.useFrame };
});
vi.mock("../../src/frame/SyncActivity.js", () => ({
  SyncActivity: (props: { source: { details: (close: () => void) => ReactElement } }) =>
    props.source.details(vi.fn()),
}));
vi.mock("../../src/calendar/where.js", async (load) => {
  const real = await load<typeof import("../../src/calendar/where.js")>();
  return {
    ...real,
    useSources: (() => ({
      events: fixture.events,
      connections: new Map(),
      calendars: [{ id: "team", shown: true, access: "reader", name: "Team", connectionId: "none" }],
      visible: () => false,
    })) as unknown as typeof real.useSources,
  };
});
vi.mock("../../src/calendar/patterns.js", async (load) => {
  const real = await load<typeof import("../../src/calendar/patterns.js")>();
  return {
    ...real,
    useMailPatterns: (() => true) as unknown as typeof real.useMailPatterns,
    useChooseChange: (() => vi.fn()) as unknown as typeof real.useChooseChange,
  };
});
vi.mock("../../src/calendar/check.js", async (load) => {
  const real = await load<typeof import("../../src/calendar/check.js")>();
  return { ...real, useCalendarCheck: (() => null) as unknown as typeof real.useCalendarCheck };
});
vi.mock("../../src/calendar/CalendarFirstStep.js", async (load) => {
  const real = await load<typeof import("../../src/calendar/CalendarFirstStep.js")>();
  return { ...real, useCalendarLoading: (() => false) as unknown as typeof real.useCalendarLoading };
});
vi.mock("../../src/calendar/faces.js", async (load) => {
  const real = await load<typeof import("../../src/calendar/faces.js")>();
  return { ...real, needsWriteReview: (() => false) as unknown as typeof real.needsWriteReview };
});
vi.mock("../../src/calendar/write-recovery.js", async (load) => {
  const real = await load<typeof import("../../src/calendar/write-recovery.js")>();
  return { ...real, useWriteRecovery: (() => ({})) as unknown as typeof real.useWriteRecovery };
});
vi.mock("../../src/calendar/connection-notice.js", async (load) => {
  const real = await load<typeof import("../../src/calendar/connection-notice.js")>();
  return { ...real, useCalendarWake: (() => undefined) as unknown as typeof real.useCalendarWake };
});
vi.mock("../../src/text/index.js", async (load) => {
  const real = await load<typeof import("../../src/text/index.js")>();
  const identity = (key: string) => key;
  return {
    ...real,
    useText: (() => identity) as unknown as typeof real.useText,
    useTimeZone: (() => "UTC") as unknown as typeof real.useTimeZone,
    useLocale: (() => "en") as unknown as typeof real.useLocale,
  };
});
const act = {
  kind: "calendar_event_update",
  scope: { kind: "following", at: "1797238800000", newEventId: "split" },
};
const held = (part: 1 | 2) => ({
  record: {
    id: "team",
    calendarId: "team",
    uid: "one-uid",
    title: "Review",
    repeat: "FREQ=WEEKLY;COUNT=4",
    recurrenceId: "",
    start: { kind: "instant", value: "20261207T090000Z" },
    writes: [{ id: "w-id", key: "w", state: "refused", reason: null, act, part, at: "2026-12-01T09:00:00Z" }],
  },
  refusals: [{ key: "w", word: "unknown" }],
});
afterEach(() => {
  cleanup();
  fixture.events = [];
  fixture.go.mockClear();
});
it("opens a refused following change on the day it names while the master stands", () => {
  fixture.events = [held(1)];
  render(<CalendarActivity />);
  screen.getByRole("button", { name: "openEvent", description: /Monday 14 December/ }).click();
  expect(fixture.go).toHaveBeenCalledWith({ place: "day", sub: "2026-12-14", open: "team@1797238800000" });
});
it("keeps the first meeting when the series is already cut", () => {
  fixture.events = [held(2)];
  render(<CalendarActivity />);
  screen.getByRole("button", { name: "openEvent", description: /Monday 7 December/ }).click();
  expect(fixture.go).toHaveBeenCalledWith({ place: "day", sub: "2026-12-07", open: "team@1796634000000" });
});
