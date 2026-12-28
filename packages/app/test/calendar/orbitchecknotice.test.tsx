/**
 * WHAT THE TEST ASKS: the notice for a refused check lands only while the refusing connection is still in
 * the mirror; a connection that left before the refusal arrives stays quiet.
 */
/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CalendarCheckScope, useCalendarCheck } from "../../src/calendar/check.js";

const report = vi.hoisted(() => vi.fn());
const mock = vi.hoisted(() => ({
  connections: [] as { id: string; provider: string; status: string }[],
  check: vi.fn(),
}));

vi.mock("../../src/frame/commands.js", () => ({ useReport: () => report }));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../src/calsetup/index.js", () => ({
  useCalendarMirror: () => ({ connections: mock.connections }),
  useSetupPort: () => ({ check: (id: string) => mock.check(id) }),
}));

const first = { id: "conn-first", provider: "google", status: "current" };
const second = { id: "conn-second", provider: "google", status: "current" };

beforeEach(() => {
  mock.check.mockReset();
});

afterEach(() => {
  cleanup();
  report.mockClear();
  mock.connections = [];
});

it("stays quiet when the refusing connection left the mirror before the refusal lands", async () => {
  let refuse!: (reason: unknown) => void;
  const waiting = new Promise<void>((_resolve, reject) => {
    refuse = reject;
  });
  mock.connections = [first, second];
  mock.check.mockImplementation((id: string) => (id === first.id ? waiting : Promise.resolve()));
  const view = renderHook(() => useCalendarCheck(), { wrapper: CalendarCheckScope });
  act(() => view.result.current!.run());
  mock.connections = [second];
  view.rerender();
  await act(async () => {
    refuse({ retryable: false });
  });
  expect(report).not.toHaveBeenCalled();
  expect(view.result.current!.busy).toBe(false);
});

it("reports the refusal once while the failing connection is still in the mirror", async () => {
  mock.connections = [first, second];
  mock.check.mockImplementation((id: string) =>
    id === first.id ? Promise.reject({ retryable: false }) : Promise.resolve(),
  );
  const view = renderHook(() => useCalendarCheck(), { wrapper: CalendarCheckScope });
  act(() => view.result.current!.run());
  await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(1));
  expect(report).toHaveBeenCalledWith("notChecked");
  expect(view.result.current!.busy).toBe(false);
});
