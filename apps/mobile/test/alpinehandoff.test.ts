/**
 * A calendar save held by the network resumes when the phone's own signal rises, with no event on the
 * window at all, and the online source tells each listener once and never a removed one.
 */
import { expect, it, vi } from "vitest";
import type { OhmailEngine } from "../web/src/engine-package";
import { phoneCalendarPort } from "../web/src/calendar-port";
import { cell } from "../web/src/cells";
import { onlineEvents } from "../web/src/signals";

async function offlineEngine() {
  const { MemoryMirrorStore } = await import("@ohmail/client-engine");
  const store = new MemoryMirrorStore();
  await store.load();
  return { store, calendarQueueReady: () => true, subscribe: () => () => undefined } as unknown as OhmailEngine;
}

it("resumes a held calendar save on the phone's rising signal, not a window event", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  try {
    const { MutationRejectedError } = await import("@ohmail/client-engine");
    const online = cell(false);
    const writeCalendar = vi
      .fn()
      .mockRejectedValueOnce(
        new MutationRejectedError("offline", { status: null, code: "network", retryable: true }),
      )
      .mockResolvedValueOnce({ answer: { write: null, events: [] }, seq: null });
    const port = phoneCalendarPort(
      await offlineEngine(),
      { writeCalendar } as unknown as NonNullable<ReturnType<OhmailEngine["calendarTransport"]>>,
      undefined,
      onlineEvents(online),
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
      online.set(true);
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

it("tells each online listener once of the rise and never one removed", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  try {
    const online = cell(false);
    const events = onlineEvents(online);
    const spy = vi.fn();
    events.addEventListener("online", spy);
    online.set(true);
    online.set(true);
    expect(spy).toHaveBeenCalledTimes(1);
    events.removeEventListener("online", spy);
    online.set(false);
    online.set(true);
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});