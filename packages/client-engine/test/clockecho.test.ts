/**
 * A moved notice says the new time once when both sides of the move read alike: the two clocks come
 * from different objects, but say the same day and hour, so the former clock adds nothing.
 */
import { describe, expect, it } from "vitest";
import { movedNotice } from "../src/notices/make.js";

const event = { id: "meeting", title: "Shift", private: false, heldBack: false };

describe("moved notice echoes one clock once", () => {
  it("drops the former clock when the day words match ('tomorrow')", () => {
    const notice = movedNotice(event, true, {
      at: { hour: 2, minute: 30, day: "tomorrow" },
      was: { hour: 2, minute: 30, day: "tomorrow" },
      allDay: false,
    });
    expect(notice).toMatchObject({ kind: "cal_change", change: "moved", at: { hour: 2, minute: 30, day: "tomorrow" }, was: null });
  });

  it("drops the former clock when two day objects name the same Sunday", () => {
    const notice = movedNotice(event, true, {
      at: { hour: 2, minute: 30, day: { month: 10, dom: 25, dow: 0 } },
      was: { hour: 2, minute: 30, day: { month: 10, dom: 25, dow: 0 } },
      allDay: false,
    });
    expect(notice).toMatchObject({ kind: "cal_change", change: "moved", at: { hour: 2, minute: 30, day: { month: 10, dom: 25, dow: 0 } }, was: null });
  });

  it("keeps the whole former clock when the day truly differs", () => {
    const notice = movedNotice(event, true, {
      at: { hour: 2, minute: 30, day: "tomorrow" },
      was: { hour: 2, minute: 30, day: "today" },
      allDay: false,
    });
    expect(notice).toMatchObject({ kind: "cal_change", change: "moved", at: { hour: 2, minute: 30, day: "tomorrow" }, was: { hour: 2, minute: 30, day: "today" } });
  });
});