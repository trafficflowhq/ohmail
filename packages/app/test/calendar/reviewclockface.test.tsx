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
const refusedAs = (id: string, start: unknown) => ({
  record: { id, calendarId: "team", title: "Review", writes: [], start },
  refusals: [{ key: id, word: "unknown" }],
});
const timed = (id: string, value: string) => refusedAs(id, { kind: "instant", value });
const saidFirst = (button: HTMLElement) =>
  document.getElementById((button.getAttribute("aria-describedby") ?? "").split(" ")[0] ?? "")?.textContent ??
  "";
const openWith = (clock: RegExp) => screen.getByRole("button", { name: "openEvent", description: clock });
afterEach(() => {
  cleanup();
  fixture.events = [];
});
describe("a timed refusal names its clock reading beside the day", () => {
  it("tells two changes on the same day apart by their clock", () => {
    fixture.events = [timed("morning-one", "20261207T090000Z"), timed("afternoon-one", "20261207T150000Z")];
    render(<CalendarActivity />);
    const morning = openWith(/Review Monday 7 December 09:00/);
    const afternoon = openWith(/Review Monday 7 December 15:00/);
    expect(morning).not.toBe(afternoon);
  });

  it("keeps a whole-day change free of any clock", () => {
    fixture.events = [
      timed("morning-one", "20261207T090000Z"),
      timed("afternoon-one", "20261207T150000Z"),
      refusedAs("date-only", { kind: "date", value: "20261207" }),
    ];
    render(<CalendarActivity />);
    const buttons = screen.getAllByRole("button", { name: "openEvent" });
    expect(buttons).toHaveLength(3);
    expect(saidFirst(buttons[2] as HTMLElement)).toBe("Review Monday 7 December Team");
  });
});
