/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CalendarPort } from "@ohmail/app-logic/calendar";
import {
  CalendarFirstStepScope,
  useCalendarFirstStep,
  useCalendarLoading,
} from "../../src/calendar/CalendarFirstStep.js";

const world = vi.hoisted(() => ({
  online: true,
  ready: true,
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
  useFrame: () => ({ host: { engine: { store: { entries: () => [], getCursor: () => "1" } } } }),
  useCalendarInvitation: () => ({ current: null }),
  useReport: () => () => undefined,
}));
vi.mock("../../src/frame/product.js", () => ({ calendarOf: () => null }));
vi.mock("../../src/calsetup/index.js", () => ({ useSetupPort: () => world.setup }));
vi.mock("../../src/calsettings/settings-read.js", () => ({
  useSharedCalendarSettings: () => ({ said: { enabledAt: world.enabledAt, unconfigured: false } }),
}));

const port = { subscribe: () => () => undefined, ready: () => world.ready } as unknown as CalendarPort;

function Step() {
  const first = useCalendarFirstStep();
  const loading = useCalendarLoading();
  return <p data-testid="step">{`${first},${loading}`}</p>;
}

const tree = () => (
  <CalendarFirstStepScope port={port}>
    <Step />
  </CalendarFirstStepScope>
);

const shown = () => screen.getByTestId("step").textContent;

beforeEach(() => {
  world.online = true;
  world.ready = true;
  world.setup.hasConnections.mockReset();
});
afterEach(cleanup);

it("drops the setup prompt when the recheck after reload fails", async () => {
  world.setup.hasConnections.mockResolvedValueOnce(false);
  const view = render(tree());
  await act(async () => {});
  expect(shown()).toBe("true,false");
  world.online = false;
  world.ready = false;
  view.rerender(tree());
  world.online = true;
  world.setup.hasConnections.mockRejectedValueOnce(new Error("offline"));
  view.rerender(tree());
  await act(async () => {});
  expect(world.setup.hasConnections).toHaveBeenCalledTimes(2);
  expect(shown()).toBe("false,true");
});

it("checks once more after the failure and stops on an unchanged rerender", async () => {
  world.setup.hasConnections.mockResolvedValueOnce(false);
  world.setup.hasConnections.mockRejectedValueOnce(new Error("offline"));
  world.setup.hasConnections.mockResolvedValueOnce(false);
  const view = render(tree());
  await act(async () => {});
  expect(shown()).toBe("true,false");
  world.online = false;
  world.ready = false;
  view.rerender(tree());
  world.online = true;
  view.rerender(tree());
  await act(async () => {});
  expect(world.setup.hasConnections).toHaveBeenCalledTimes(2);
  expect(shown()).toBe("false,true");
  world.online = false;
  view.rerender(tree());
  world.online = true;
  view.rerender(tree());
  await act(async () => {});
  expect(world.setup.hasConnections).toHaveBeenCalledTimes(3);
  expect(shown()).toBe("true,false");
  view.rerender(tree());
  expect(world.setup.hasConnections).toHaveBeenCalledTimes(3);
  expect(shown()).toBe("true,false");
});
