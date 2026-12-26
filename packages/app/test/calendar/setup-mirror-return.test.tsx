/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CalendarPort } from "@ohmail/app-logic/calendar";
import { CalendarFirstStepScope, useCalendarFirstStep } from "../../src/calendar/CalendarFirstStep.js";

const world = vi.hoisted(() => {
  const gates: Array<(connected: boolean) => void> = [];
  return {
    enabledAt: null as string | null,
    held: false,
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
      engine: { store: { entries: (kind: string) => (world.held && kind === "calendar" ? [{}] : []) } },
    },
  }),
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
  world.held = false;
  world.gates.length = 0;
  world.setup.hasConnections.mockClear();
});
afterEach(cleanup);

it("asks the mirror again once the held connection lets go", async () => {
  world.enabledAt = "2026-12-01T00:00:00Z";
  const view = render(tree());
  await act(async () => {
    world.gates[0]!(false);
  });
  expect(shown()).toBe("true");
  world.held = true;
  view.rerender(tree());
  expect(shown()).toBe("false");
  world.held = false;
  view.rerender(tree());
  expect(world.setup.hasConnections).toHaveBeenCalledTimes(2);
  expect(shown()).toBe("false");
});

it("keeps a fresh emptiness proof for the new reading", async () => {
  world.enabledAt = "2026-12-01T00:00:00Z";
  const view = render(tree());
  await act(async () => {
    world.gates[0]!(false);
  });
  world.held = true;
  view.rerender(tree());
  world.held = false;
  view.rerender(tree());
  expect(shown()).toBe("false");
  await act(async () => {
    world.gates[1]!(false);
  });
  expect(shown()).toBe("true");
  view.rerender(tree());
  expect(world.setup.hasConnections).toHaveBeenCalledTimes(2);
});
