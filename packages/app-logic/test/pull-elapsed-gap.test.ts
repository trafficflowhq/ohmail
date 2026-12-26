/** @vitest-environment jsdom */
/**
 * The pull gate must read a clock that ignores wall-clock jumps: a rollback must not block a due
 * retry, and a jump forward must not unlock one early.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePullNewMail } from "../src/session/pull-new-mail.js";

const world = vi.hoisted(() => {
  const engine = {
    pullAvailable: () => true,
    read: () => ({ entries: () => [] }),
    syncOnce: () => Promise.resolve(),
    requestPull: vi.fn(async (_cursor: undefined, wait: (ms: number) => void) => {
      wait(10_000);
      return null;
    }),
  };
  return { engine };
});

vi.mock("../src/engine/context.js", () => ({
  useEngine: () => world.engine,
  useDemoMode: () => false,
}));
vi.mock("../src/session/browser-online.js", () => ({
  useBrowserOnline: () => true,
}));

const clock = { wall: 100_000_000, mono: 2_000 };

function advance(elapsed: number, jump = 0) {
  clock.mono += elapsed;
  clock.wall += elapsed + jump;
}

beforeEach(() => {
  clock.wall = 100_000_000;
  clock.mono = 2_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock.wall);
  vi.spyOn(performance, "now").mockImplementation(() => clock.mono);
});

afterEach(() => {
  vi.restoreAllMocks();
  world.engine.requestPull.mockClear();
});

describe("the pull wait across a clock jump", () => {
  it("retries once the wait has passed even when the wall clock rolled back", async () => {
    const { result, unmount } = renderHook(() => usePullNewMail(undefined));
    await act(async () => {
      result.current.pull();
    });
    expect(world.engine.requestPull).toHaveBeenCalledTimes(1);
    advance(10_000, -3_600_000);
    await act(async () => {
      result.current.pull();
    });
    expect(world.engine.requestPull).toHaveBeenCalledTimes(2);
    unmount();
  });

  it("holds the wait when the wall clock jumps forward", async () => {
    const { result, unmount } = renderHook(() => usePullNewMail(undefined));
    await act(async () => {
      result.current.pull();
    });
    expect(world.engine.requestPull).toHaveBeenCalledTimes(1);
    advance(1_000, 3_600_000);
    await act(async () => {
      result.current.pull();
    });
    expect(world.engine.requestPull).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("holds one request just short of the server wait", async () => {
    const { result, unmount } = renderHook(() => usePullNewMail(undefined));
    await act(async () => {
      result.current.pull();
    });
    advance(9_999);
    await act(async () => {
      result.current.pull();
    });
    expect(world.engine.requestPull).toHaveBeenCalledTimes(1);
    unmount();
  });
});
