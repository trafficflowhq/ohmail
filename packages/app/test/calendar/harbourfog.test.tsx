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

let releaseSecond: (value: boolean) => void = () => undefined;

beforeEach(() => {
  world.online = true;
  world.ready = true;
  world.setup.hasConnections.mockReset();
  const second = new Promise<boolean>((resolve) => {
    releaseSecond = resolve;
  });
  world.setup.hasConnections.mockResolvedValueOnce(false);
  world.setup.hasConnections.mockImplementationOnce(() => second);
});
afterEach(cleanup);

it("holds the setup prompt while the second check is still pending", async () => {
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
});

it("keeps the prompt until the mirror says the account is ready", async () => {
  const view = render(tree());
  await act(async () => {});
  expect(shown()).toBe("true,false");
  world.online = false;
  world.ready = false;
  view.rerender(tree());
  world.online = true;
  view.rerender(tree());
  await act(async () => {});
  await act(async () => {
    releaseSecond(true);
  });
  expect(shown()).toBe("false,true");
  expect(world.setup.hasConnections).toHaveBeenCalledTimes(2);
  world.ready = true;
  view.rerender(tree());
  await act(async () => {});
  expect(shown()).toBe("false,false");
  expect(world.setup.hasConnections).toHaveBeenCalledTimes(2);
});
