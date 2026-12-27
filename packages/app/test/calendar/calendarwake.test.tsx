/** @vitest-environment jsdom */
/**
 * THE CONNECTION COMES BACK: a first read that failed or stalled while offline is owed one
 * re-read the moment the browser is online again — and only one.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarPatterns } from "../../src/calendar/patterns.js";

const world = vi.hoisted(() => {
  const engine = {
    subscribe: () => () => undefined,
    calendarRead: () => world.outcome,
    readCalendar: vi.fn(),
  };
  return {
    online: false,
    outcome: undefined as { kind: string; word?: string } | undefined,
    engine,
  };
});

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { engine: world.engine, session: {} }, route: {} }),
  useNotice: () => undefined,
}));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
}));
vi.mock("@ohmail/app-logic/engine", () => ({
  useEngineOrNull: () => null,
  useSyncStatus: () => ({ failures: 0 }),
}));
vi.mock("@ohmail/app-logic/session/browser-online", () => ({
  useBrowserOnline: () => world.online,
}));

beforeEach(() => {
  world.online = false;
  world.outcome = undefined;
  world.engine.readCalendar.mockClear();
});
afterEach(() => cleanup());

function open() {
  const draw = () => <CalendarPatterns pending>plain text</CalendarPatterns>;
  const { rerender } = render(draw());
  return () => rerender(draw());
}

describe("the calendar's read when the connection returns", () => {
  it("reads once when the browser comes back after a failed first read", () => {
    world.outcome = { kind: "failed", word: "unavailable" };
    const again = open();
    expect(world.engine.readCalendar).toHaveBeenCalledTimes(0);
    world.online = true;
    again();
    expect(world.engine.readCalendar).toHaveBeenCalledTimes(1);
    world.outcome = { kind: "pending" };
    again();
    expect(world.engine.readCalendar).toHaveBeenCalledTimes(1);
    world.outcome = { kind: "failed", word: "unavailable" };
    again();
    expect(world.engine.readCalendar).toHaveBeenCalledTimes(1);
  });

  it("keeps a stalled read owed until the browser is online, then reads once", () => {
    world.outcome = { kind: "pending" };
    const again = open();
    world.online = true;
    again();
    expect(world.engine.readCalendar).toHaveBeenCalledTimes(0);
    world.outcome = { kind: "stalled" };
    again();
    expect(world.engine.readCalendar).toHaveBeenCalledTimes(1);
  });

  it("makes no read of its own when the failed first read was already online", () => {
    world.online = true;
    world.outcome = { kind: "failed", word: "unavailable" };
    open();
    expect(world.engine.readCalendar).toHaveBeenCalledTimes(0);
  });
});
