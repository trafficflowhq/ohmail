import type { CalendarSetupTransport } from "@ohmail/client-engine";
import type { CalendarConnectionRecord } from "@ohmail/wire";
import { expect, it, vi } from "vitest";
import { calendarSetupPortOf } from "../../src/calendar/setup/port-of.js";

it("reads an explicitly requested provider check to completion while the browser is hidden", async () => {
  vi.useFakeTimers();
  try {
    const started = new Date(Date.UTC(2026, 11, 8, 10)).toISOString();
    const finished = new Date(Date.UTC(2026, 11, 8, 10, 0, 10)).toISOString();
    const queued = {
      id: "calendar",
      status: "active",
      lastSyncedAt: null,
      updatedAt: started,
    } as CalendarConnectionRecord;
    const completed = { ...queued, lastSyncedAt: finished, updatedAt: finished };
    let provider: CalendarConnectionRecord = queued;
    let mirrored: CalendarConnectionRecord = queued;
    const post = Promise.withResolvers<{ connection: CalendarConnectionRecord; seq: number }>();
    const transport = { checkCalendarConnection: () => post.promise } as unknown as CalendarSetupTransport;
    const pull = vi.fn(async () => {
      mirrored = provider;
    });
    let hidden = false;
    const setup = calendarSetupPortOf(transport, pull, () => "unused", {
      hidden: () => hidden,
      current: () => true,
    });

    const check = setup.check("calendar");
    hidden = true;
    post.resolve({ connection: queued, seq: 1 });
    await check;
    expect(pull).toHaveBeenCalledTimes(1);

    provider = completed;
    await vi.advanceTimersByTimeAsync(8_000);
    expect(mirrored).toEqual(completed);
    expect(pull).toHaveBeenCalledTimes(2);
    hidden = false;
    await vi.advanceTimersByTimeAsync(16_000);
    expect(pull).toHaveBeenCalledTimes(2);

    hidden = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pull).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pull).toHaveBeenCalledTimes(6);
  } finally {
    vi.useRealTimers();
  }
});
