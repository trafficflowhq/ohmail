/** @vitest-environment jsdom */
import type { ReactElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarActivity } from "../../src/calendar/CalendarActivity.js";
const fixture = vi.hoisted(() => ({ events: [] as unknown[], calendars: [] as unknown[] }));
const calendars = (teamName: string) => [
  { id: "team", shown: true, access: "reader", name: teamName, connectionId: "none" },
  { id: "home", shown: true, access: "reader", name: "Home", connectionId: "none" },
];
vi.mock("../../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../../src/frame/commands.js")>();
  const { heardNow } = await import("../support/heard-now.js");
  const frame = () => ({
    host: { ...heardNow(), wires: { calendar: {} } },
    commands: { go: vi.fn(), event: vi.fn() },
  });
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
      calendars: fixture.calendars,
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
  return {
    ...real,
    useText: (() => (key: string) => key) as unknown as typeof real.useText,
    useTimeZone: (() => "UTC") as unknown as typeof real.useTimeZone,
    useLocale: (() => "en") as unknown as typeof real.useLocale,
  };
});
afterEach(() => cleanup());
beforeEach(() => Object.assign(fixture, { events: [], calendars: calendars("Team") }));
const textOf = (id: string) => document.getElementById(id)?.textContent ?? "";
const said = (button: HTMLElement) =>
  (button.getAttribute("aria-describedby") ?? "").split(" ").map(textOf).join(" ");
const namedBy = (pattern: RegExp) =>
  screen.getAllByRole("button", { name: "openEvent" }).filter((button) => pattern.test(said(button)));
const refused = (id: string, calendarId: string) => ({
  record: { id, calendarId, title: "Review", writes: [], start: { kind: "date", value: "20261207" } },
  refusals: [{ key: id, word: "unknown" }],
});
describe("each failed change names the calendar it belongs to", () => {
  it("tells apart two failures on one day by their calendar", () => {
    fixture.events = [refused("first-one", "team"), refused("second-one", "home")];
    render(<CalendarActivity />);
    const team = namedBy(/Review Monday 7 December.*Team.*refusal\.unknown/);
    const home = namedBy(/Review Monday 7 December.*Home.*refusal\.unknown/);
    expect(team).toHaveLength(1);
    expect(home).toHaveLength(1);
    expect(team[0]).not.toBe(home[0]);
  });
  it("says nothing extra when the calendar has no name", () => {
    fixture.calendars = calendars("");
    fixture.events = [refused("first-one", "team")];
    render(<CalendarActivity />);
    const text = said(screen.getByRole("button", { name: "openEvent" }));
    expect(text).toMatch(/Review Monday 7 December.*refusal\.unknown.*notSaved$/);
    expect(text).not.toContain("undefined");
    expect(screen.getByRole("listitem").textContent).toContain("Review");
  });
});
