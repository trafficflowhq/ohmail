/**
 * THE MIRROR'S EVENTS ARE LAZY: reading metadata reads no events; only eventsOn pays for them, once per mirror.
 */
import { describe, expect, it, vi } from "vitest";
import { readMirror } from "../../src/calsetup/mirror.js";
import { calendarRecord, mirror } from "./world.js";

function world() {
  const w = mirror();
  w.put("calendar", "cal-1", calendarRecord());
  w.put("calendar_event", "a", { id: "a", calendarId: "cal-1" });
  w.put("calendar_event", "b", { id: "b", calendarId: "cal-2" });
  const events = vi.spyOn(w.port, "events");
  return { w, events };
}

describe("readMirror", () => {
  it("reads the calendars without touching the events", () => {
    const { w, events } = world();
    const m = readMirror(w.engine, w.port);
    expect(m.calendars.map((c) => c.name)).toEqual(["Studio"]);
    expect(events).toHaveBeenCalledTimes(0);
  });

  it("counts events on demand, once per mirror", () => {
    const { w, events } = world();
    const m = readMirror(w.engine, w.port);
    expect(m.eventsOn(new Set(["cal-1"]))).toBe(1);
    expect(m.eventsOn(new Set(["cal-1", "cal-2"]))).toBe(2);
    expect(events).toHaveBeenCalledTimes(1);
    w.put("calendar_event", "c", { id: "c", calendarId: "cal-1" });
    const fresh = readMirror(w.engine, w.port);
    expect(fresh.eventsOn(new Set(["cal-1"]))).toBe(2);
    expect(events).toHaveBeenCalledTimes(2);
  });
});
