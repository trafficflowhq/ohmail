/** @vitest-environment jsdom */
/**
 * THE ACCOUNTS SUMMARY'S WORD FOLLOWS THE WORST STATE: a failing account, a removing one and an overdue check each
 * say their own thing; none of them passes for "In step".
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnectionRecord } from "@ohmail/app-logic/calendar";
import { useAccountsSummary } from "../../src/calsettings/accounts/summary.js";
import { connectionRecord } from "../calsetup/world.js";

const world = vi.hoisted(() => ({ connections: [] as unknown[] }));

vi.mock("../../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../../src/frame/commands.js")>();
  const { heardNow } = await import("../support/heard-now.js");
  return {
    ...real,
    useFrame: (() => ({
      host: heardNow(),
    })) as unknown as typeof real.useFrame,
  };
});
vi.mock("../../src/calsetup/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/calsetup/index.js")>()),
  useCalendarMirror: () => ({ connections: world.connections, calendars: [] }),
}));
vi.mock("../../src/calsettings/settings-read.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/calsettings/settings-read.js")>()),
  useSharedCalendarSettings: () => undefined,
}));
vi.mock("../../src/text/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/text/index.js")>()),
  useText: () => (key: string) => key,
  useLocale: () => "en",
}));

afterEach(cleanup);

const HOST = "calendar.example.test";

function record(id: string, over: Partial<CalendarConnectionRecord> = {}): CalendarConnectionRecord {
  return connectionRecord({ id, serverHost: HOST, nextPollAt: null, ...over });
}

function showing(connections: CalendarConnectionRecord[]) {
  world.connections = connections;
  return renderHook(() => useAccountsSummary());
}

describe("The accounts summary", () => {
  it("names a failing account failing, then follows the mirror to removing and to in step", () => {
    const { result, rerender } = showing([
      record("conn-1", { status: "failing", errorCode: "host_unresolved" }),
    ]);
    expect(result.current?.value).toBe("accounts.state.failing");
    expect(result.current?.count).toBe("1");
    expect(result.current?.detail).toBe("way.caldav");

    world.connections = [record("conn-2", { status: "removing" })];
    rerender();
    expect(result.current?.value).toBe("accounts.state.removing");

    world.connections = [record("conn-3", { status: "active", errorCode: null })];
    rerender();
    expect(result.current?.value).toBe("accounts.state.inStep");
  });

  it("puts an overdue check above removing, and a failing account above the overdue one", () => {
    const overdue = record("conn-1", { nextPollAt: "2020-01-01T00:00:00.000Z", lastSyncedAt: null });
    const removing = record("conn-2", { status: "removing" });
    expect(showing([overdue, removing]).result.current?.value).toBe("accounts.state.overdue");

    const failing = record("conn-3", { status: "failing", errorCode: "host_unresolved" });
    expect(showing([failing, overdue]).result.current?.value).toBe("accounts.state.failing");
  });

  it("says there are no accounts when the mirror is empty", () => {
    const { result } = showing([]);
    expect(result.current?.value).toBe("accounts.noneShort");
    expect(result.current?.count).toBeUndefined();
    expect(result.current?.detail).toBeUndefined();
  });
});
