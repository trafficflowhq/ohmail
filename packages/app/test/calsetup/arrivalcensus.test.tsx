/**
 * HELD INVITATIONS ARE NOBODY'S EVENTS: the eventsOn count leaves out invitations held back from the calendar.
 */
import { describe, expect, it, vi } from "vitest";
import { readMirror } from "../../src/calsetup/mirror.js";
import { mirror } from "./world.js";

describe("readMirror eventsOn", () => {
  it("leaves held invitations out of the count", () => {
    const w = mirror();
    w.put("calendar_event", "held-a", { id: "held-a", calendarId: "a", heldBack: true });
    w.put("calendar_event", "held-b", { id: "held-b", calendarId: "b", heldBack: true });
    w.put("calendar_event", "shown-b", { id: "shown-b", calendarId: "b", heldBack: false });
    const m = readMirror(w.engine, w.port);
    expect(m.eventsOn(new Set(["a"]))).toBe(0);
    expect(m.eventsOn(new Set(["b"]))).toBe(1);
  });

  it("counts visible events and reads the events once per mirror", () => {
    const w = mirror();
    w.put("calendar_event", "held-c", { id: "held-c", calendarId: "c", heldBack: true });
    w.put("calendar_event", "shown-c", { id: "shown-c", calendarId: "c", heldBack: false });
    const events = vi.spyOn(w.port, "events");
    const m = readMirror(w.engine, w.port);
    expect(m.eventsOn(new Set(["c"]))).toBe(1);
    expect(m.eventsOn(new Set(["c"]))).toBe(1);
    expect(events).toHaveBeenCalledTimes(1);
  });
});
