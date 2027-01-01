/** @vitest-environment jsdom */
/**
 * THE ACTIVITY LOOP AND A QUIET EVENT: an event with no stage, refusal, answer or occurrence edit
 * is passed before the calendar lookup runs, so its calendarId is never read; an empty refusal list
 * still counts as a refusal and keeps the record's writes on the path.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CalendarActivity } from "../../src/calendar/CalendarActivity.js";

const fixture = vi.hoisted(() => {
  const seen = vi.fn(() => "team");
  const quiet = { id: "quiet-one", writes: [] as string[] };
  Object.defineProperty(quiet, "calendarId", { get: seen });
  const refused = { id: "refused-one", calendarId: "team", writes: [] as string[] };
  return { seen, quiet, refused, events: [] as unknown[] };
});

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
      connections: new Map(),
      calendars: [{ id: "team", shown: true, access: "reader", name: "Team" }],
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
  SyncActivity: (props: { source: { counter?: string } }) => (
    <span data-testid="counter">{props.source.counter ?? ""}</span>
  ),
}));

afterEach(() => {
  cleanup();
  fixture.events = [];
  fixture.seen.mockClear();
});

describe("the activity loop and a quiet event", () => {
  it("passes a quiet event before the calendar lookup", () => {
    fixture.events = [
      { record: fixture.quiet },
      { record: fixture.refused, refusals: [{ key: "r", word: "unknown" }] },
    ];
    render(<CalendarActivity />);
    expect(screen.getByTestId("counter").textContent).toBe("1");
    expect(fixture.seen).not.toHaveBeenCalled();
  });

  it("keeps an event with a waiting answer on the path", () => {
    fixture.events = [{ record: fixture.refused, refusals: [{ key: "r", word: "unknown" }] }];
    const view = render(<CalendarActivity />);
    expect(screen.getByTestId("counter").textContent).toBe("1");
    fixture.events = [
      { record: fixture.quiet, answers: [{ at: "123", stage: { at: "device", wait: "offline" } }] },
      { record: fixture.refused, refusals: [{ key: "r", word: "unknown" }] },
    ];
    view.rerender(<CalendarActivity />);
    expect(screen.getByTestId("counter").textContent).toBe("2");
  });
});
