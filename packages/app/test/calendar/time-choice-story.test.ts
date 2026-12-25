import { describe, expect, it } from "vitest";
import {
  clockValue,
  endTimeOptions,
  parseTimeInput,
  type TimeOption,
} from "../../src/calendar/time-picker-options.js";

const STEP = 15;
const CHOICES = 95;
const STEPS_PER_SEED = 32;

interface StepRecord {
  readonly seed: number;
  readonly step: number;
  readonly start: number;
  readonly options: TimeOption[];
  readonly picked: TimeOption;
}

// One seed, one stream: every draw advances the same linear-congruential state.
function runChain(seed: number): StepRecord[] {
  let state = seed;
  const draw = (n: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 4294967296) * n);
  };
  const records: StepRecord[] = [];
  let start = draw(1440 / STEP) * STEP;
  for (let step = 0; step < STEPS_PER_SEED; step += 1) {
    if (step === 1) start = 0;
    if (step === 2) start = 1425;
    const minutes = parseTimeInput(clockValue(start));
    if (minutes === null) throw new Error(`seed ${seed} step ${step}: clock did not read back`);
    const options = endTimeOptions(minutes);
    const choice = options[draw(CHOICES)];
    if (choice === undefined) throw new Error(`seed ${seed} step ${step}: no drawn choice`);
    records.push({ seed, step, start, options, picked: choice });
    start = choice.minutes;
  }
  return records;
}

describe("quarter-hour end choices across midnight", () => {
  it("lists ninety-five quarter-hour choices, past midnight past the day", () => {
    for (const seed of [21, 22]) {
      for (const record of runChain(seed)) {
        const label = `seed ${record.seed} step ${record.step} from ${record.start}`;
        expect(record.options, `${label}: ninety-five choices`).toHaveLength(CHOICES);
        for (let offset = 1; offset <= CHOICES; offset += 1) {
          const total = record.start + offset * STEP;
          expect(record.options[offset - 1], `${label}: offset ${offset}`).toEqual({
            minutes: total % 1440,
            dayOffset: total >= 1440 ? 1 : 0,
          });
        }
        if (record.start === 1425) {
          expect(record.options[0], `${label}: first choice past midnight`).toEqual({
            minutes: 0,
            dayOffset: 1,
          });
        }
      }
    }
  });

  it("reads both spellings and drops exactly the picked minute from the next choices", () => {
    for (const seed of [21, 22]) {
      const records = runChain(seed);
      for (const [index, record] of records.entries()) {
        const label = `seed ${record.seed} step ${record.step}`;
        const withColon = clockValue(record.picked.minutes);
        const withoutColon = withColon.replace(":", "");
        expect(parseTimeInput(withColon), `${label}: colon spelling`).toBe(record.picked.minutes);
        expect(parseTimeInput(withoutColon), `${label}: without the colon`).toBe(record.picked.minutes);
        const next = records[index + 1];
        if (next === undefined || next.start !== record.picked.minutes) continue;
        const kept = next.options.filter((option) => option.minutes === record.picked.minutes);
        expect(kept, `${label}: next choices drop the picked minute`).toHaveLength(0);
        const distinct = new Set(next.options.map((option) => option.minutes));
        expect(distinct.size, `${label}: next choices repeat nothing`).toBe(CHOICES);
      }
    }
  });
});
