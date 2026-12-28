import { describe, expect, it, vi } from "vitest";
import { CALENDAR_SPAN_CASES, heldBySpan, type SpanFacts } from "../src/engine/calendar-span.js";

/**
 * The case table is one answer for every span: the list is bound once, so checking a booking
 * against several spans never enumerates it again per span.
 */

const D = 86_400_000;
const T = Date.UTC(2026, 11, 28);
const HOUR = 3_600_000;

const SPANS = [
  { fromMs: T, toMs: T + D },
  { fromMs: T - 8 * D, toMs: T - 7 * D },
];

const factsOf = (startsAt: number, occurrenceAt: number | null): SpanFacts => ({
  startsAt, endsAt: startsAt + HOUR, occurrenceAt, thisAndFuture: false,
});

/** Counts how many times the case table is enumerated; the spy is restored before assertions. */
function enumeratingCheck(check: () => boolean): { answer: boolean; enumerations: number } {
  const spy = vi.spyOn(Object, "values");
  let answer: boolean;
  let enumerations: number;
  try {
    answer = check();
    enumerations = spy.mock.calls.filter((call) => call[0] === CALENDAR_SPAN_CASES).length;
  } finally {
    spy.mockRestore();
  }
  return { answer, enumerations };
}

describe("when new events are checked against the spans", () => {
  it("keeps a booking inside the earlier span with no table enumeration", () => {
    const { answer, enumerations } = enumeratingCheck(() => heldBySpan(factsOf(T - 8 * D, null), SPANS));
    expect(answer).toBe(true);
    expect(enumerations).toBe(0);
  });

  it("lets go of a booking before every span with no table enumeration", () => {
    const { answer, enumerations } = enumeratingCheck(() => heldBySpan(factsOf(T - 20 * D, null), SPANS));
    expect(answer).toBe(false);
    expect(enumerations).toBe(0);
  });

  it("keeps a booking whose replaced occurrence lies in the earlier span", () => {
    const { answer, enumerations } = enumeratingCheck(
      () => heldBySpan(factsOf(T - 20 * D, T - 7 * D), SPANS),
    );
    expect(answer).toBe(true);
    expect(enumerations).toBe(0);
  });
});