import { describe, expect, it } from "vitest";
import { eventTimeOf, instantOf, intlZones, type EventTime, type StoredTime } from "@ohmail/cal-core";

import { reschedule } from "../src/calendar/reschedule.js";

const zones = intlZones();
const ZURICH = "Europe/Zurich";
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const durations = [15, 30, 60, 90] as const;

/** Stored fields are decoded through the product's own readers before any number is compared. */
const timeOf = (field: StoredTime): EventTime => {
  const time = eventTimeOf(field);
  if (time === null) throw new Error("stored field did not decode");
  return time;
};

const epochOfTime = (time: EventTime): number => {
  const at = instantOf(time, zones);
  if (at === null) throw new Error("time is not a moment");
  return at.epochMs;
};

const epochOf = (field: StoredTime): number => epochOfTime(timeOf(field));

const instantAt = (stamp: string): EventTime => timeOf({ kind: "instant", value: stamp });

const stampOf = (epochMs: number): string => {
  const d = new Date(epochMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(
    d.getUTCHours(),
  )}${pad(d.getUTCMinutes())}00Z`;
};

/**
 * Noon in Zurich in both clock-change weeks: the move into spring costs an hour of real time,
 * the move out of autumn adds one.
 */
const seasons = [
  { name: "march", anchor: "20260328T110000Z", forward: 23 * HOUR_MS },
  { name: "october", anchor: "20261024T100000Z", forward: 25 * HOUR_MS },
] as const;

describe("a noon meeting across the Zurich clock changes", () => {
  it("holds noon and its whole length over a one-day move and back", () => {
    for (const season of seasons) {
      for (const duration of durations) {
        const note = season.name + " at length " + duration;
        const start = instantAt(season.anchor);
        const end = instantAt(stampOf(epochOfTime(start) + duration * MINUTE_MS));
        const moved = reschedule(start, end, 1, 0, ZURICH, zones);
        if (moved === null) throw new Error(note + ": the move returned nothing");
        expect(epochOf(moved.start) - epochOfTime(start), note).toBe(season.forward);
        expect(epochOf(moved.end) - epochOf(moved.start), note).toBe(duration * MINUTE_MS);
        const back = reschedule(timeOf(moved.start), timeOf(moved.end), -1, 0, ZURICH, zones);
        if (back === null) throw new Error(note + ": the way back returned nothing");
        expect(epochOf(back.start), note).toBe(epochOfTime(start));
        expect(epochOf(back.end), note).toBe(epochOfTime(end));
      }
    }
  });

  it("takes a within-day minute move off the moved pair and back", () => {
    for (const season of seasons) {
      for (const duration of durations) {
        const note = season.name + " at length " + duration;
        const start = instantAt(season.anchor);
        const end = instantAt(stampOf(epochOfTime(start) + duration * MINUTE_MS));
        const moved = reschedule(start, end, 1, 0, ZURICH, zones);
        if (moved === null) throw new Error(note + ": the move returned nothing");
        for (const minutes of [15, 30, 45]) {
          const nudged = reschedule(timeOf(moved.start), timeOf(moved.end), 0, minutes, ZURICH, zones);
          if (nudged === null) throw new Error(note + ": the minute move returned nothing");
          expect(epochOf(nudged.start) - epochOf(moved.start), note + " by " + minutes).toBe(
            minutes * MINUTE_MS,
          );
          expect(epochOf(nudged.end) - epochOf(moved.end), note + " by " + minutes).toBe(minutes * MINUTE_MS);
          const home = reschedule(timeOf(nudged.start), timeOf(nudged.end), 0, -minutes, ZURICH, zones);
          if (home === null) throw new Error(note + ": the way back returned nothing");
          expect(epochOf(home.start), note + " by " + minutes).toBe(epochOf(moved.start));
          expect(epochOf(home.end), note + " by " + minutes).toBe(epochOf(moved.end));
        }
      }
    }
    const start = instantAt(seasons[0].anchor);
    const end = instantAt(stampOf(epochOfTime(start) + 30 * MINUTE_MS));
    expect(reschedule(start, end, 0, 0, ZURICH, zones)).toBeNull();
  });

  it("holds over drawn choices from a fixed seed", () => {
    let s = 127;
    const pick = (n: number) => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return Math.floor((s / 4294967296) * n);
    };
    const dayMoves = [-1, 1];
    const minuteMoves = [-45, -30, -15, 15, 30, 45];
    for (let step = 0; step < 24; step++) {
      const note = "seed 127 step " + step;
      const season = seasons[pick(2)];
      const duration = durations[pick(4)];
      const dayMove = dayMoves[pick(2)];
      const minuteMove = minuteMoves[pick(6)];
      const start = instantAt(season.anchor);
      const end = instantAt(stampOf(epochOfTime(start) + duration * MINUTE_MS));
      // Only the two forward shifts differ from a plain day; moving back from these anchors is a plain day.
      const dayDelta = dayMove === 1 ? season.forward : -24 * HOUR_MS;
      const expected = dayDelta + minuteMove * MINUTE_MS;
      const moved = reschedule(start, end, dayMove, minuteMove, ZURICH, zones);
      if (moved === null) throw new Error(note + ": the move returned nothing");
      expect(epochOf(moved.start) - epochOfTime(start), note).toBe(expected);
      expect(epochOf(moved.end) - epochOfTime(start), note).toBe(expected + duration * MINUTE_MS);
      const back = reschedule(timeOf(moved.start), timeOf(moved.end), -dayMove, -minuteMove, ZURICH, zones);
      if (back === null) throw new Error(note + ": the way back returned nothing");
      expect(epochOf(back.start), note).toBe(epochOfTime(start));
      expect(epochOf(back.end), note).toBe(epochOfTime(end));
    }
  });
});
