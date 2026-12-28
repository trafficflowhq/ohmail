/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useHostCalendarNotices } from "../../src/calendar/alerts/host.js";

vi.mock("../../src/engine/context.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/engine/context.js")>()),
  useSyncStatus: () => ({}),
}));

vi.mock("../../src/session/session-truth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/session/session-truth.js")>()),
  useSessionDead: () => false,
  sessionIsDead: () => false,
}));

const realOptions = new Intl.DateTimeFormat().resolvedOptions();
let spy: ReturnType<typeof vi.spyOn> | null = null;

afterEach(() => {
  spy?.mockRestore();
  spy = null;
});

const host = {
  engine: { store: {} },
  wires: { calendar: {} },
  device: { notifications: "none" },
  session: { scope: null, state: "none" },
} as unknown as Parameters<typeof useHostCalendarNotices>[0];

it("keeps the reminder's clock on the device's zone after the device's UTC offset changes", async () => {
  spy = vi
    .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
    .mockReturnValue({ ...realOptions, timeZone: "+05:30" });
  const view = renderHook(() => useHostCalendarNotices(host, [], () => false, []));
  const reads = view.result.current!;
  const t = Date.UTC(2026, 11, 20);
  expect(reads.clock(t, t)).toEqual({ hour: 5, minute: 30, day: "today" });

  // readerZone caches one reading per turn; let it pass before the device moves.
  await Promise.resolve();
  spy.mockReturnValue({ ...realOptions, timeZone: "-03:30" });
  expect(reads.clock(t, t)).toEqual({ hour: 20, minute: 30, day: "today" });
  view.unmount();
});
