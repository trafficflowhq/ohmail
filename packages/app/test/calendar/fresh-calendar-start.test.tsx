/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CalendarPort } from "@ohmail/app-logic/calendar";
import {
  CalendarFirstStepScope,
  useCalendarFirstStep,
  useCalendarSwitched,
} from "../../src/calendar/CalendarFirstStep.js";

const world = vi.hoisted(() => {
  const gates: Array<(connected: boolean) => void> = [];
  return {
    enabledAt: null as string | null,
    ready: true,
    cursor: "0",
    /** What the server's settings say, where it is not what the mirror holds; `undefined`: not answered yet. */
    said: "mirrored" as string | undefined,
    /** The row number each calendar here came with, by its place; the settings row came with 7. */
    calendars: [] as number[],
    /** The calendar the server says new events go to. */
    goesTo: null as string | null,
    gates,
    setup: {
      hasConnections: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            gates.push(resolve);
          }),
      ),
    },
  };
});

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: {
      engine: {
        store: {
          entries: (kind: string) =>
            kind === "settings"
              ? [{ seq: 7, entity: { calendarEnabledAt: world.enabledAt } }]
              : kind === "calendar"
                ? world.calendars.map((seq) => ({ seq, entity: {} }))
                : [],
          get: (kind: string, id: string) =>
            kind === "calendar" && world.calendars[Number(id)] !== undefined ? {} : undefined,
          getCursor: () => {
            if (world.ready) throw new Error("asked outside a load");
            return world.cursor;
          },
        },
      },
    },
  }),
  useCalendarInvitation: () => ({ current: null }),
  useReport: () => () => undefined,
}));
vi.mock("../../src/frame/product.js", () => ({ calendarOf: () => null }));
vi.mock("../../src/calsetup/index.js", () => ({ useSetupPort: () => world.setup }));
vi.mock("../../src/calsettings/settings-read.js", () => ({
  useSharedCalendarSettings: () => ({
    said:
      world.said === undefined
        ? null
        : {
            enabledAt: world.said === "mirrored" ? world.enabledAt : world.said,
            unconfigured: false,
            newEventsCalendarId: world.goesTo,
          },
  }),
}));

const port = {
  subscribe: () => () => undefined,
  ready: () => world.ready,
} as unknown as CalendarPort;

function Step() {
  return <p data-testid="step">{String(useCalendarFirstStep())}</p>;
}

const tree = () => (
  <CalendarFirstStepScope port={port}>
    <Step />
  </CalendarFirstStepScope>
);

const shown = () => screen.getByTestId("step").textContent;

beforeEach(() => {
  world.enabledAt = null;
  world.ready = true;
  world.cursor = "0";
  world.said = "mirrored";
  world.calendars = [];
  world.goesTo = null;
  world.gates.length = 0;
  world.setup.hasConnections.mockClear();
});
afterEach(cleanup);

it("keeps the setup prompt while the server has no connections for the activation", async () => {
  world.enabledAt = "2026-12-01T00:00:00Z";
  const view = render(tree());
  await act(async () => {
    world.gates[0]!(false);
  });
  expect(shown()).toBe("true");
  view.rerender(tree());
  expect(world.setup.hasConnections).toHaveBeenCalledTimes(1);
});

it("asks again when a newer activation reaches the screen", async () => {
  world.enabledAt = "2026-12-01T00:00:00Z";
  const view = render(tree());
  await act(async () => {
    world.gates[0]!(false);
  });
  expect(shown()).toBe("true");
  world.enabledAt = "2026-12-22T00:00:00Z";
  view.rerender(tree());
  expect(world.setup.hasConnections).toHaveBeenCalledTimes(2);
  expect(shown()).toBe("false");
  await act(async () => {
    world.gates[1]!(true);
  });
  expect(shown()).toBe("false");
});

const ON = "2026-12-01T00:00:00Z";
it.each([
  ["a first load still brings the mail: its calendars can be used", {}, "false"],
  [
    "the calendar was switched on again: what is here belongs to the time before",
    { cursor: "later" },
    "true",
  ],
  [
    "a first load that broke off left calendars, and the calendar was switched on again since",
    { said: "2026-12-22T00:00:00Z" },
    "true",
  ],
  ["one calendar was left by a load that broke off", { calendars: [7, 3] }, "true"],
  ["the calendar new events go to is not known yet", { said: undefined }, "true"],
  ["the calendar new events go to is here", { goesTo: "1" }, "false"],
  ["the calendar new events go to was made elsewhere and is not here yet", { goesTo: "2" }, "true"],
])("while the calendar is read: %s", (_when, here, hidden) => {
  Object.assign(world, { enabledAt: ON, ready: false, calendars: [7, 7], ...here });
  const Hidden = () => <p data-testid="hidden">{String(useCalendarSwitched())}</p>;
  render(
    <CalendarFirstStepScope port={port}>
      <Hidden />
    </CalendarFirstStepScope>,
  );
  expect(screen.getByTestId("hidden").textContent).toBe(hidden);
});
