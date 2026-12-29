/** @vitest-environment jsdom */
/**
 * THE SLASH SEARCH KEEPS THE SHOWN MONTH: after scrolling Month forward, the slash carries a day of the shown
 * month into search, even when the route still names a day of the month the rail has left.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KeyBinding } from "@ohmail/app-logic/keys";
import { CalendarKeys } from "../../src/calendar/CalendarKeys.js";

const world = vi.hoisted(
  (): {
    bindings: readonly KeyBinding[];
    go: ReturnType<typeof vi.fn>;
    route: Record<string, unknown>;
    viewport: { month: string } | null;
  } => ({ bindings: [], go: vi.fn(), route: {}, viewport: null }),
);

vi.mock("@ohmail/app-logic/keys", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/app-logic/keys")>();
  return {
    ...real,
    useKeyBindings: (bindings: readonly KeyBinding[]) => {
      world.bindings = bindings;
    },
  };
});
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    commands: { go: world.go },
    route: world.route,
    host: { wires: { calendar: {} } },
  }),
}));
vi.mock("../../src/frame/FrameRoot.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/frame/FrameRoot.js")>()),
  useFrameElement: () => ({ current: null }),
}));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (word: string) => word,
  useTimeZone: () => "UTC",
}));
vi.mock("../../src/month/MonthRunScope.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/month/MonthRunScope.js")>();
  return {
    ...real,
    useMonthViewport: () => world.viewport,
  };
});
vi.mock("../../src/calendar/check.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/calendar/check.js")>()),
  useCalendarCheck: () => null,
}));
vi.mock("../../src/calendar/use-new-event.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/calendar/use-new-event.js")>()),
  useNewEvent: () => null,
}));

function mount(sub: string | null, month: string | null): void {
  world.viewport = month === null ? null : { month };
  world.route = { place: "month", sub, open: null, stage: null, words: {} };
  render(<CalendarKeys zone="UTC" />);
}

function pressSlash(): void {
  const binding = world.bindings.find((b) => b.chord === "/");
  expect(binding).toBeDefined();
  binding?.run();
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  world.bindings = [];
  world.go.mockClear();
  world.viewport = null;
});

describe("the slash search keeps the shown month", () => {
  it("carries the first day of the shown month when the route still names a day of the past month", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-28T12:00:00Z"));
    mount("2026-12-28", "2027-02");
    pressSlash();
    expect(world.go.mock.calls).toEqual([[{ place: "calsearch", sub: "2027-02-01" }]]);
  });

  it("keeps the route day when its month is the shown month", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-28T12:00:00Z"));
    mount("2027-02-15", "2027-02");
    pressSlash();
    expect(world.go.mock.calls).toEqual([[{ place: "calsearch", sub: "2027-02-15" }]]);
  });
});
