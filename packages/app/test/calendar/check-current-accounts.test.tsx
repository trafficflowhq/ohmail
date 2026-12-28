/**
 * WHAT THE TEST ASKS: the Check-now busy mark follows only the connections on screen now. A check pending
 * on a connection that left does not keep the remaining ones busy, and a connection joining the mirror does
 * not start a second batch while the first is still in flight.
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

const first = { id: "conn-first", provider: "google", status: "active" };
const second = { id: "conn-second", provider: "google", status: "active" };

beforeEach(() => {
  mock.check.mockReset();
});

afterEach(() => {
  cleanup();
  report.mockClear();
  mock.connections = [];
});

it("leaves a departed slow connection out of busy and checks the one that stays", async () => {
  let refuseFirst!: (reason: unknown) => void;
  let resolveSecond!: () => void;
  const firstWait = new Promise<void>((_resolve, reject) => {
    refuseFirst = reject;
  });
  const secondWait = new Promise<void>((resolve) => {
    resolveSecond = resolve;
  });
  mock.connections = [first];
  mock.check.mockImplementation((id: string) => (id === first.id ? firstWait : secondWait));
  const view = renderHook(() => useCalendarCheck(), { wrapper: CalendarCheckScope });
  act(() => view.result.current!.run());
  mock.connections = [second];
  view.rerender();
  expect(view.result.current!.busy).toBe(false);
  act(() => {
    view.result.current!.run();
    view.result.current!.run();
  });
  expect(mock.check.mock.calls).toEqual([[first.id], [second.id]]);
  expect(view.result.current!.busy).toBe(true);
  await act(async () => {
    refuseFirst({ retryable: false });
  });
  expect(report).not.toHaveBeenCalled();
  expect(view.result.current!.busy).toBe(true);
  await act(async () => {
    resolveSecond();
  });
  expect(view.result.current!.busy).toBe(false);
});

it("keeps one batch while a second connection joins the mirror", async () => {
  let resolveFirst!: () => void;
  const firstWait = new Promise<void>((resolve) => {
    resolveFirst = resolve;
  });
  mock.connections = [first];
  mock.check.mockImplementation(() => firstWait);
  const view = renderHook(() => useCalendarCheck(), { wrapper: CalendarCheckScope });
  act(() => view.result.current!.run());
  mock.connections = [first, second];
  view.rerender();
  expect(view.result.current!.busy).toBe(true);
  act(() => view.result.current!.run());
  expect(mock.check.mock.calls).toEqual([[first.id]]);
  await act(async () => {
    resolveFirst();
  });
  expect(view.result.current!.busy).toBe(false);
});

it("says nothing about a refusal that a later run has made good", async () => {
  let resolveSecond!: () => void;
  const secondWait = new Promise<void>((resolve) => {
    resolveSecond = resolve;
  });
  mock.connections = [first, second];
  mock.check.mockImplementation((id: string) =>
    id === first.id ? Promise.reject({ retryable: false }) : secondWait,
  );
  const view = renderHook(() => useCalendarCheck(), { wrapper: CalendarCheckScope });
  await act(async () => view.result.current!.run());
  mock.connections = [first];
  view.rerender();
  mock.check.mockImplementation(() => Promise.resolve());
  await act(async () => view.result.current!.run());
  await act(async () => {
    resolveSecond();
  });
  expect(mock.check.mock.calls).toEqual([[first.id], [second.id], [first.id]]);
  expect(report).not.toHaveBeenCalled();
});
