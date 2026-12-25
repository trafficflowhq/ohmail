import { describe, expect, it } from "vitest";
import type { BoundKey } from "@ohmail/app-logic/keys";
import { foldRows } from "../../src/keys/sheet/rows.js";

/**
 * Two keyboard spellings of one label fold into one row, and a reason is printed for the row only when every
 * spelling gives the same one. The walk below drives every state pair the sheet can meet: both spellings resting,
 * one resting for a different reason than the other, one live, and — from the third read on — every combination
 * drawn from a seeded walk so the fold is checked over all of them, not just the pairs we thought of.
 */

type State = "live" | "no_cursor" | "layout_same";

const states: readonly State[] = ["live", "no_cursor", "layout_same"];
const reasons = { no_cursor: "Pick", layout_same: "Same" };

function makeDraw(seed: number) {
  let s = seed;
  return (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 4294967296) * n);
  };
}

function ohbox(chord: string, state: State): BoundKey {
  const key: BoundKey = { chord, group: "navigate", label: "Ohbox" };
  if (state === "live") return key;
  return { ...key, disabled: true, disabledReason: state };
}

const help: BoundKey = { chord: "?", group: "navigate", label: "Help" };

/** One reading: both Ohbox spellings, a duplicate of the first, and the Help chord. */
function read(one: State, two: State) {
  return foldRows([ohbox("1", one), ohbox("g o", two), ohbox("1", one), help], "Ctrl", reasons);
}

function check(seed: number, step: number, note: string, ok: boolean, got: unknown) {
  if (!ok) throw new Error(`seed ${seed} step ${step}: ${note} — got ${JSON.stringify(got)}`);
}

describe("the sheet's spellings of one label", () => {
  it("folds both spellings into one row and rests it only when neither spelling works", () => {
    const first = read("no_cursor", "no_cursor");
    expect(first).toHaveLength(2);
    for (const seed of [91, 92]) {
      const draw = makeDraw(seed);
      const script: readonly (readonly [State, State])[] = [
        ["no_cursor", "no_cursor"],
        ["no_cursor", "layout_same"],
        ["no_cursor", "live"],
      ];
      for (let step = 0; step < 24; step++) {
        const one: State = step < 3 ? script[step][0] : states[draw(3)];
        const two: State = step < 3 ? script[step][1] : states[draw(3)];
        const rows = read(one, two);
        check(seed, step, "two rows, Ohbox first", rows.length === 2, rows.length);
        check(
          seed,
          step,
          "first row is Ohbox with both spellings in order",
          rows[0]?.label === "Ohbox" && JSON.stringify(rows[0]?.keys) === JSON.stringify([["1"], ["g", "o"]]),
          rows[0],
        );
        check(
          seed,
          step,
          "second row is Help with its chord",
          rows[1]?.label === "Help" && JSON.stringify(rows[1]?.keys) === JSON.stringify([["?"]]),
          rows[1],
        );
        const bothResting = one !== "live" && two !== "live";
        check(
          seed,
          step,
          "Ohbox rests only when neither spelling works",
          (rows[0]?.disabled === true) === bothResting,
          rows[0]?.disabled,
        );
        check(
          seed,
          step,
          "Help never rests",
          rows[1]?.disabled === undefined && rows[1]?.disabledReason === undefined,
          rows[1],
        );
      }
    }
  });

  it("prints a reason only when every spelling gives the same one", () => {
    for (const seed of [91, 92]) {
      const draw = makeDraw(seed);
      const script: readonly (readonly [State, State])[] = [
        ["no_cursor", "no_cursor"],
        ["no_cursor", "layout_same"],
        ["no_cursor", "live"],
      ];
      for (let step = 0; step < 24; step++) {
        const one: State = step < 3 ? script[step][0] : states[draw(3)];
        const two: State = step < 3 ? script[step][1] : states[draw(3)];
        const rows = read(one, two);
        const mapped =
          one === two && one !== "live" ? reasons[one as "no_cursor" | "layout_same"] : undefined;
        if (step === 0)
          check(seed, step, "the first read says Pick", rows[0]?.disabledReason === "Pick", rows[0]);
        else if (step < 3)
          check(
            seed,
            step,
            `read ${step + 1} carries no reason`,
            rows[0]?.disabledReason === undefined,
            rows[0],
          );
        check(
          seed,
          step,
          "the reason stands only when the spellings agree on it",
          rows[0]?.disabledReason === mapped,
          rows[0]?.disabledReason,
        );
      }
    }
  });
});
