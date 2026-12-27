/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CalendarPort } from "@ohmail/app-logic/calendar";
import { CalendarFirstStepScope, useCalendarFirstStep } from "../../src/calendar/CalendarFirstStep.js";

const world = vi.hoisted(() => ({
  online: true,
  enabledAt: "2026-12-01T00:00:00Z" as string | null,
  setup: {
    hasConnections: vi.fn(),
  },
}));

vi.mock("@ohmail/app-logic/session/browser-online", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/session/browser-online")>();
  return { ...actual, useBrowserOnline: () => world.online };
});
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: {
      engine: { store: { entries: () => [] } },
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
  world.online = true;
  world.enabledAt = "2026-12-01T00:00:00Z";
  world.setup.hasConnections.mockReset();
  world.setup.hasConnections.mockRejectedValueOnce(new Error("offline"));
  world.setup.hasConnections.mockResolvedValue(false);
});
afterEach(cleanup);

it("checks the mirror again once the device is back online", async () => {
  const view = render(tree());
  await act(async () => {});
  expect(shown()).toBe("false");
  world.online = false;
  view.rerender(tree());
  expect(world.setup.hasConnections).toHaveBeenCalledTimes(1);
  expect(shown()).toBe("false");
  world.online = true;
  view.rerender(tree());
  await act(async () => {});
  expect(world.setup.hasConnections).toHaveBeenCalledTimes(2);
  expect(shown()).toBe("true");
});

it("does not ask again on an unchanged rerender", async () => {
  const view = render(tree());
  await act(async () => {});
  world.online = false;
  view.rerender(tree());
  world.online = true;
  view.rerender(tree());
  await act(async () => {});
  expect(world.setup.hasConnections).toHaveBeenCalledTimes(2);
  expect(shown()).toBe("true");
  view.rerender(tree());
  expect(world.setup.hasConnections).toHaveBeenCalledTimes(2);
  expect(shown()).toBe("true");
});
