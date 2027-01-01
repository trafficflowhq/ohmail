/** @vitest-environment jsdom */
import type { ReactElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CalendarActivity } from "../../src/calendar/CalendarActivity.js";
const fixture = vi.hoisted(() => ({ events: [] as unknown[] }));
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
const said = (button: HTMLElement) =>
  (button.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
const refused = (id: string, value: string) => ({
  record: { id, calendarId: "team", title: "Review", writes: [], start: { kind: "date", value } },
  refusals: [{ key: id, word: "unknown" }],
});
const openWith = (day: RegExp) => screen.getByRole("button", { name: "openEvent", description: day });
afterEach(() => {
  cleanup();
  fixture.events = [];
});
describe("each refused change names the day it belongs to", () => {
  it("tells two changes on different days apart by their description", () => {
    fixture.events = [refused("first-one", "20261207"), refused("second-one", "20261214")];
    render(<CalendarActivity />);
    const first = openWith(/Review Monday 7 December/);
    const second = openWith(/Review Monday 14 December/);
    expect(first).not.toBe(second);
    expect(said(first)).toMatch(/notSaved$/);
    expect(said(second)).toMatch(/notSaved$/);
  });

  it("keeps the button name and the refusal reason whole", () => {
    fixture.events = [refused("first-one", "20261207"), refused("second-one", "20261214")];
    render(<CalendarActivity />);
    expect(screen.getAllByRole("button", { name: "openEvent" })).toHaveLength(2);
    for (const button of screen.getAllByRole("button", { name: "openEvent" })) {
      expect(said(button)).toContain("refusal.unknown");
    }
  });
});
