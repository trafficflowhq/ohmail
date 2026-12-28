import { describe, expect, it } from "vitest";
import { rowTime } from "../../../src/calendar/spans/rows.js";

describe("a cancelled meeting on its row", () => {
  const base = {
    day: "2026-12-27",
    lastDay: "2026-12-27",
    today: "2026-12-27",
    allDay: false,
    first: true,
    startMinute: 600,
    endMinute: 660,
  };

  it("is not on now, and keeps its scheduled hours", () => {
    const input = { ...base, item: { state: "off" } };
    const { time, now } = rowTime(input, base.today, 630);
    expect(now).toBe(false);
    expect(time).toEqual({ kind: "at", from: 600, to: 660 });
  });

  it("is not on now when it is a later day of a run", () => {
    const tail = { ...base, first: false, startMinute: null };
    expect(rowTime({ ...tail, item: { state: "off" } }, base.today, 630)).toEqual({
      time: { kind: "until", minute: 660 },
      now: false,
    });
    const multi = { ...tail, lastDay: "2026-12-28" };
    expect(rowTime({ ...multi, item: { state: "off" } }, base.today, 630)).toEqual({
      time: { kind: "untilDay", day: "2026-12-28" },
      now: false,
    });
  });

  it("stays hot when the event is plain", () => {
    const input = { ...base, item: { state: "plain" } };
    const { time, now } = rowTime(input, base.today, 630);
    expect(now).toBe(true);
    expect(time).toEqual({ kind: "until", minute: 660 });
  });
});
