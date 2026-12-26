/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CalendarPort } from "@ohmail/app-logic/calendar";
import { CalendarFirstStepScope, useCalendarFirstStep } from "../../src/calendar/CalendarFirstStep.js";

const world = vi.hoisted(() => {
  const gates: Array<(connected: boolean) => void> = [];
  return {
    enabledAt: null as string | null,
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
  useFrame: () => ({ host: { engine: { store: { entries: () => [] } } } }),
  useCalendarInvitation: () => ({ current: null }),
  useReport: () => () => undefined,
}));
vi.mock("../../src/frame/product.js", () => ({ calendarOf: () => null }));
vi.mock("../../src/calsetup/index.js", () => ({ useSetupPort: () => world.setup }));
vi.mock("../../src/calsettings/settings-read.js", () => ({
  useSharedCalendarSettings: () => ({ said: { enabledAt: world.enabledAt, unconfigured: false } }),
}));

const port = {
  subscribe: () => () => undefined,
  ready: () => true,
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
