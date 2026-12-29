/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@ohmail/app-logic/engine", () => ({ useDemoMode: () => false }));
vi.mock("../../src/frame/index.js", () => ({
  useFrame: () => ({
    commands: {},
    host: { capabilities: { awayRunsOn: "service" } },
    route: { place: "ohbox", sub: null },
  }),
}));
vi.mock("../../src/frame/FrameRoot.js", () => ({ useFrameElement: () => ({ current: null }) }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (key: string) => key,
}));

import { useAwayNotice } from "../../src/settings/away/notice.js";

const row = {
  enabled: true,
  audience: "everyone",
  throttle: "per_day",
  piles: ["ohbox"],
  startsAt: "2026-12-01T12:00:00Z",
  endsAt: "2026-12-01T13:00:00Z",
};
const feed = {
  start() {},
  subscribe: () => () => {},
  read: () => row,
} as unknown as Parameters<typeof useAwayNotice>[0];

afterEach(() => {
  vi.useRealTimers();
});

it("stays silent before the saved start of the responder hours", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T11:00:00Z"));
  const hook = renderHook(() => useAwayNotice(feed));
  expect(hook.result.current).toEqual([]);
});

it("says away only between the saved hours, then falls silent after the end", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T11:00:00Z"));
  const hook = renderHook(() => useAwayNotice(feed));
  act(() => vi.advanceTimersByTime(3_600_000));
  expect(hook.result.current).toHaveLength(1);
  expect(hook.result.current[0].kind).toBe("away");
  act(() => vi.advanceTimersByTime(3_600_000));
  expect(hook.result.current).toEqual([]);
});
