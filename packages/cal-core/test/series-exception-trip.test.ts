/**
 * A moved appointment keeps its birth identity through export: written and read again, the changed
 * occurrence still answers to the moment it was first at, wherever it stands now, and the rule's
 * other days are untouched. The turns come from the seed walk the plan names.
 */
import { describe, expect, it } from "vitest";
import { readCalendar, writeCalendar, zonesOf, type CalObject } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { expandSeries, seriesOf, type Expansion, type ExpansionWindow } from "../src/recur/series.js";
import type { ZoneSource } from "../src/time/types.js";
import { intlZones } from "../src/time/zones.js";
import { textOf } from "./support.js";

const platform = intlZones();
/** What a reader of calendar text uses: the platform's rules for a zone it knows. */
const zonesFor = (calendar: CalObject): ZoneSource => zonesOf(calendar, platform);

const HALF_HOUR_MS = 30 * 60 * 1000;
const TURNS_PER_SEED = 32;

/** One turn: which instance is excluded, which is moved, and the hour it moves to. */
interface Turn {
  readonly excluded: number;
  readonly moved: number;
  readonly hour: number;
}

/** The plan's walk: from the seed, each draw advances one step of the linear congruence and scales it to n choices. */
function turnsOf(seed: number): Turn[] {
  let s = seed;
  const draw = (n: number): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 4294967296) * n);
  };
  const turns: Turn[] = [];
  for (let step = 0; step < TURNS_PER_SEED; step++) {
    const first = draw(5) + 1;
    const rest = [1, 2, 3, 4, 5].filter((i) => i !== first);
    turns.push({ excluded: first, moved: rest[draw(4)]!, hour: 11 + draw(3) });
  }
  return turns;
}

/** The 09:00Z moment the rule makes on instance i of the week beginning 2 March. */
const bornAt = (i: number): number => Date.UTC(2026, 2, 2 + 7 * i, 9);

/** Milliseconds as the compact instant a file line carries. */
const stamp = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;

/** The file a turn asks for: the series with one excluded day and one changed occurrence beside it. */
function fileFor(turn: Turn): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//ohmail//trip//EN",
    "BEGIN:VEVENT",
    "UID:trip",
    "DTSTAMP:20260301T000000Z",
    "DTSTART:20260302T090000Z",
    "DTEND:20260302T093000Z",
    "RRULE:FREQ=WEEKLY;COUNT=6",
    `EXDATE:${stamp(bornAt(turn.excluded))}`,
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:trip",
    "DTSTAMP:20260301T000000Z",
    `RECURRENCE-ID:${stamp(bornAt(turn.moved))}`,
    `DTSTART:${stamp(Date.UTC(2026, 2, 2 + 7 * turn.moved, turn.hour))}`,
    `DTEND:${stamp(Date.UTC(2026, 2, 2 + 7 * turn.moved, turn.hour, 30))}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.join("\r\n")}\r\n`;
}

const read = (source: string): CalObject => {
  const result = readCalendar(source, DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar;
};

/** The calendar after the export: written by this package, then read again from its text. */
const reopened = (fileText: string): CalObject => {
  const written = writeCalendar(read(fileText));
  return read(textOf(written));
};

/** The six-week window beginning at 2 March midnight. */
const WINDOW: ExpansionWindow = {
  startMs: Date.UTC(2026, 2, 2),
  endMs: Date.UTC(2026, 2, 2 + 42),
  viewerZone: "Etc/UTC",
};

const expandOne = (calendar: CalObject, window: ExpansionWindow): Expansion => {
  const zones = zonesFor(calendar);
  return expandSeries(seriesOf(calendar.events, zones)[0]!, window, zones);
};

type Shape = readonly [number, number, number, string];

/** Every occurrence as born-moment, start, end and source; the moments are narrowed, not cast. */
const shapeOf = (expansion: Expansion): Shape[] =>
  expansion.occurrences
    .map((o): Shape => {
      if (o.key.kind !== "instant") throw new Error(`the key is not a moment, it is ${o.key.kind}`);
      if (o.start.kind !== "instant") throw new Error(`the start is not a moment, it is ${o.start.kind}`);
      if (o.end.kind !== "instant") throw new Error(`the end is not a moment, it is ${o.end.kind}`);
      return [o.key.epochMs, o.start.epochMs, o.end.epochMs, o.source];
    })
    .sort((a, b) => a[1] - b[1] || a[2] - b[2]);

/** What the window must hold: five rows, the moved one under its birth moment, the rest by the rule. */
const expectedOf = (turn: Turn): Shape[] => {
  const rows: Shape[] = [];
  for (let i = 0; i <= 5; i++) {
    const born = bornAt(i);
    if (i === turn.excluded) continue;
    if (i === turn.moved)
      rows.push([
        born,
        Date.UTC(2026, 2, 2 + 7 * i, turn.hour),
        Date.UTC(2026, 2, 2 + 7 * i, turn.hour, 30),
        "override",
      ]);
    else rows.push([born, born, born + HALF_HOUR_MS, "rule"]);
  }
  return rows.sort((a, b) => a[1] - b[1] || a[2] - b[2]);
};

describe("a moved appointment keeps its birth identity through export", () => {
  it("answers the same five occurrences before and after the export, on every turn", () => {
    for (const seed of [38, 39]) {
      const turns = turnsOf(seed);
      for (const [step, turn] of turns.entries()) {
        const label = `seed ${seed}, step ${step}`;
        const before = shapeOf(expandOne(read(fileFor(turn)), WINDOW));
        const after = shapeOf(expandOne(reopened(fileFor(turn)), WINDOW));
        const wanted = expectedOf(turn);
        expect(before, `${label}, before export`).toEqual(wanted);
        expect(after, `${label}, after export`).toEqual(wanted);
        expect(after.filter((row) => row[3] === "override")).toHaveLength(1);
        expect(after.filter((row) => row[3] === "rule")).toHaveLength(4);
      }
    }
  });

  it("places the moved occurrence only in its new half hour, under its birth key", () => {
    for (const seed of [38, 39]) {
      const turns = turnsOf(seed);
      for (const [step, turn] of turns.entries()) {
        const label = `seed ${seed}, step ${step}`;
        const calendar = reopened(fileFor(turn));
        const zones = zonesFor(calendar);
        const series = seriesOf(calendar.events, zones)[0]!;
        const born = bornAt(turn.moved);
        const movedStart = Date.UTC(2026, 2, 2 + 7 * turn.moved, turn.hour);
        const atBirth = expandSeries(
          series,
          { startMs: born, endMs: born + HALF_HOUR_MS, viewerZone: "Etc/UTC" },
          zones,
        );
        expect(atBirth.occurrences, `${label}, the old half hour`).toEqual([]);
        expect(atBirth.capped, `${label}, the old half hour`).toBe(false);
        const now = expandSeries(
          series,
          { startMs: movedStart, endMs: movedStart + HALF_HOUR_MS, viewerZone: "Etc/UTC" },
          zones,
        );
        expect(now.capped, `${label}, the new half hour`).toBe(false);
        expect(now.occurrences, `${label}, the new half hour`).toHaveLength(1);
        const found = now.occurrences[0]!;
        expect(found.source, `${label}, the moved one`).toBe("override");
        expect(found.key, `${label}, the key is still the birth moment`).toEqual({
          kind: "instant",
          epochMs: born,
        });
        expect(found.start, `${label}, the moved start`).toEqual({ kind: "instant", epochMs: movedStart });
        expect(found.end, `${label}, the moved end`).toEqual({
          kind: "instant",
          epochMs: movedStart + HALF_HOUR_MS,
        });
      }
    }
  });
});
