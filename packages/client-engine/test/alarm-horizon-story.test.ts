/**
 * A phone holds a set of alerts ahead and the days pass: each step the clock moves later, late
 * appointments enter the window and early ones leave it. Two seeded walks — every jump is drawn
 * from the seed alone — read the exact list at every stop, and a read past the last appointment
 * shows the set emptied, then filled again from the start.
 */
import { describe, expect, it } from "vitest";
import {
  AHEAD_DAYS, AHEAD_LATE_MS, AHEAD_MAX, aheadAlert, aheadSet, readAheadSet, type NoticeAhead,
} from "@ohmail/client-engine";

const HOUR = 3_600_000;
const DAY = 86_400_000;
/** Tuesday 10 November 2026, 09:00 UTC: the first occurrence's start. */
const T = Date.UTC(2026, 10, 10, 9);
const SCOPE = "mb-1";
const shown = { id: "0b6f5c1e-2f0a-4c55-9d53-1f0d6b0a7c11", title: "Catalogue weekly", private: false, heldBack: false };

/** Eighty occurrences an hour apart, lead of zero minutes, so each alert rings at its start. */
function occurrences(): NoticeAhead[] {
  const all: NoticeAhead[] = [];
  for (let i = 0; i < 80; i++) {
    const made = aheadAlert(shown, true, { startMs: T + i * HOUR, allDay: false, leadMin: 0, acts: [] });
    if (made === null) throw new Error(`occurrence ${i} made no alert`);
    all.push(made);
  }
  return all;
}

/** What a surface must be handed: the alerts in time order from the edge of lateness to the window's end, at most what a phone holds. */
function expectedIds(alerts: readonly NoticeAhead[], nowMs: number): string[] {
  const since = nowMs - AHEAD_LATE_MS;
  const until = nowMs + AHEAD_DAYS * DAY;
  const ids: string[] = [];
  for (const one of alerts) {
    if (one.atMs < since || one.atMs > until) continue;
    ids.push(one.id);
    if (ids.length === AHEAD_MAX) break;
  }
  return ids;
}

/** The same alerts in no order at all: reversed, with two of them handed in twice. */
function handed(alerts: readonly NoticeAhead[]): NoticeAhead[] {
  return [...alerts].reverse().concat(alerts[0], alerts[20]);
}

function checkAt(alerts: NoticeAhead[], nowMs: number, seed: number, step: number): void {
  const set = aheadSet(SCOPE, handed(alerts), nowMs);
  const where = `seed ${seed}, step ${step}`;
  expect(set, where).not.toBeNull();
  expect(set!.scope, where).toBe(SCOPE);
  expect(set!.alerts.map((a) => a.id), where).toEqual(expectedIds(alerts, nowMs));
  expect(readAheadSet(JSON.parse(JSON.stringify(set!))), where).toEqual(set!);
}

describe("a full reminder list as days pass", () => {
  it("keeps exact ids in order on every read, from two seeds", () => {
    const alerts = occurrences();
    for (const seed of [91, 92]) {
      let s = seed >>> 0;
      const draw = (n: number): number => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return Math.floor((s / 4294967296) * n);
      };
      checkAt(alerts, T, seed, 0);
      // The first alert stands at the edge of lateness; one millisecond past it, the next one takes its place.
      const atEdge = aheadSet(SCOPE, handed(alerts), T + AHEAD_LATE_MS)!.alerts.map((a) => a.id);
      expect(atEdge, `seed ${seed}`).toContain(alerts[0].id);
      const pastEdge = aheadSet(SCOPE, handed(alerts), T + AHEAD_LATE_MS + 1)!.alerts.map((a) => a.id);
      expect(pastEdge, `seed ${seed}`).not.toContain(alerts[0].id);
      expect(pastEdge, `seed ${seed}`).toContain(alerts[AHEAD_MAX].id);
      let now = T + AHEAD_LATE_MS + 1;
      for (let step = 1; step <= 24; step++) {
        now += (1 + draw(5)) * HOUR;
        checkAt(alerts, now, seed, step);
      }
    }
  });

  it("empties past the last appointment and fills again at the first start", () => {
    const alerts = occurrences();
    const later = aheadSet(SCOPE, alerts, T + 4 * DAY);
    expect(later).not.toBeNull();
    expect(later!.alerts).toEqual([]);
    expect(aheadSet(SCOPE, alerts, T)!.alerts.map((a) => a.id)).toEqual(
      alerts.slice(0, AHEAD_MAX).map((a) => a.id),
    );
  });
});