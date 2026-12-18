import { expect, it, vi } from "vitest";
import type { OhmailEngine } from "../web/src/engine-package";
import { phoneCalendarPort } from "../web/src/calendar-port";

it("follows the phone engine's readiness for the current calendar switch", () => {
  const calendarReady = vi.fn(() => false);
  const engine = { calendarReady, store: {}, subscribe: () => () => undefined } as unknown as OhmailEngine;
  const port = phoneCalendarPort(engine, {} as NonNullable<ReturnType<OhmailEngine["calendarTransport"]>>, undefined);
  expect(port.ready?.("current")).toBe(false);
  expect(calendarReady).toHaveBeenCalledWith("current");
  calendarReady.mockReturnValue(true);
  expect(port.ready?.("current")).toBe(true);
});
it("resumes a phone save on the online event before the retry timer", async () => {
  vi.useFakeTimers();
  const window = new EventTarget();
  vi.stubGlobal("window", window);
  try {
    const { MemoryMirrorStore, MutationRejectedError } = await import("@ohmail/client-engine");
    const store = new MemoryMirrorStore();
    await store.load();
    const engine = {
      store,
      calendarQueueReady: () => true,
      subscribe: () => () => undefined,
    } as unknown as OhmailEngine;
    const writeCalendar = vi
      .fn()
      .mockRejectedValueOnce(
        new MutationRejectedError("offline", { status: null, code: "network", retryable: true }),
      )
      .mockResolvedValueOnce({ answer: { write: null, events: [] }, seq: null });
    const port = phoneCalendarPort(
      engine,
      { writeCalendar } as unknown as NonNullable<ReturnType<OhmailEngine["calendarTransport"]>>,
      undefined,
    );
    const stop = port.activate();
    try {
      await port.press({
        kind: "calendar_event_update",
        eventId: "event",
        base: new Date().toISOString(),
        scope: { kind: "record" },
        change: { title: "Later" },
      });
      await port.flush();
      expect(writeCalendar).toHaveBeenCalledTimes(1);
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(1);
      expect(writeCalendar).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("sends a phone's owed save once for twenty reconnects of a network that comes and goes", async () => {
  vi.useFakeTimers();
  const window = new EventTarget();
  vi.stubGlobal("window", window);
  try {
    const { MemoryMirrorStore, MutationRejectedError } = await import("@ohmail/client-engine");
    const store = new MemoryMirrorStore();
    await store.load();
    const engine = {
      store,
      calendarQueueReady: () => true,
      subscribe: () => () => undefined,
    } as unknown as OhmailEngine;
    const began = Date.now();
    const sent: number[] = [];
    const writeCalendar = vi.fn(async () => {
      sent.push(Date.now() - began);
      throw new MutationRejectedError("offline", { status: null, code: "network", retryable: true });
    });
    const port = phoneCalendarPort(
      engine,
      { writeCalendar } as unknown as NonNullable<ReturnType<OhmailEngine["calendarTransport"]>>,
      undefined,
    );
    const stop = port.activate();
    try {
      await port.press({
        kind: "calendar_event_update",
        eventId: "event",
        base: new Date().toISOString(),
        scope: { kind: "record" },
        change: { title: "Later" },
      });
      await vi.advanceTimersByTimeAsync(0);
      for (let n = 0; n < 20; n++) {
        window.dispatchEvent(new Event("online"));
        await vi.advanceTimersByTimeAsync(500);
      }
      // The press, the first reconnect, and the save's own doubling wait after that: two and four seconds on.
      expect(sent).toEqual([0, 0, 2000, 6000]);
    } finally {
      stop();
    }
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
