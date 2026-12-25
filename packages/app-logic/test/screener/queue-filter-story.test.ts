/**
 * The waiting filter followed to its last sender: a queue of two receipts suggestions and one row with nothing to
 * answer starts at counts 2 and 1; as each receipts row starts leaving the pressed filter clears when the group
 * empties, and only the leftover group is no longer a partition. Then a seeded walk through appends, exits, restores
 * and presses, checked after every action against counts tallied independently.
 */
import { expect, it } from "vitest";
import type { ScreenerSenderDTO } from "@ohmail/wire";
import {
  activeFilterOf,
  FILTER_ORDER,
  filterChoices,
  filterCounts,
  type FilterCounts,
  type ScreenerFilterId,
} from "../../src/screener/filter.js";

/** Only the fields the filter reads: the id and the suggestion (or its absence). */
type QueueRow = Pick<ScreenerSenderDTO, "id"> & {
  ai: { dest: "ohbox" | "reads" | "receipts" | "screened" | "spam" | "screener" } | null;
};

function asRow(row: QueueRow): ScreenerSenderDTO {
  return row as unknown as ScreenerSenderDTO;
}

/** The story's first queue: two receipts suggestions and one row with no suggestion at all. */
function storyQueue(): QueueRow[] {
  return [
    { id: "receipt-holder-first", ai: { dest: "receipts" } },
    { id: "receipt-holder-second", ai: { dest: "receipts" } },
    { id: "no-advice-yet", ai: null },
  ];
}

function groupOf(row: QueueRow): ScreenerFilterId {
  return row.ai == null || row.ai.dest === "screener" ? "none" : row.ai.dest;
}

/** The independent tally: walk the reference map, skip the exiting, count. Not the code under test. */
function tally(groups: ReadonlyMap<string, ScreenerFilterId>, exiting: ReadonlySet<string>): FilterCounts {
  const totals: Record<ScreenerFilterId, number> = {
    ohbox: 0,
    reads: 0,
    receipts: 0,
    screened: 0,
    spam: 0,
    none: 0,
  };
  for (const [id, group] of groups) if (!exiting.has(id)) totals[group] += 1;
  return totals;
}

/** One draw of the story's own generator: advance, then take a slot in range. */
function draw(state: number, choices: number): [number, number] {
  const next = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return [next, Math.floor((next / 4294967296) * choices)];
}

it("the pressed receipts filter clears when the last receipts sender starts leaving", () => {
  const rows = storyQueue().map(asRow);
  const exiting = new Set<string>();
  const isExiting = (id: string) => exiting.has(id);
  let filter: ScreenerFilterId | null = "receipts";

  const phase = (step: number) => {
    const counts = filterCounts(rows, isExiting);
    return { counts, active: activeFilterOf(filter, counts), choices: filterChoices(counts) };
  };

  // Before: two receipts and one none, the receipts filter pressed.
  const before = phase(1);
  expect(before.counts.receipts, "seed 21 step 1: receipts count").toBe(2);
  expect(before.counts.none, "seed 21 step 1: none count").toBe(1);
  expect(before.active, "seed 21 step 1: the pressed filter stands while its group has rows").toBe(
    "receipts",
  );
  expect([...before.choices], "seed 21 step 1: two groups are a partition").toEqual(["receipts", "none"]);

  // Between: one receipts row starts leaving, one still waits.
  exiting.add("receipt-holder-first");
  const between = phase(2);
  expect(between.counts.receipts, "seed 21 step 2: one receipts row left, one waits").toBe(1);
  expect(between.active, "seed 21 step 2: the filter stays while the group still has a row").toBe("receipts");
  expect([...between.choices], "seed 21 step 2: still two groups").toEqual(["receipts", "none"]);

  // After: the last receipts row starts leaving; the filter lets itself go.
  exiting.add("receipt-holder-second");
  const after = phase(3);
  expect(after.counts.receipts, "seed 21 step 3: no receipts row is left").toBe(0);
  expect(
    after.active,
    "seed 21 step 3: the emptied filter clears instead of showing an empty pane",
  ).toBeNull();
  expect(
    [...after.choices],
    "seed 21 step 3: only the leftover group is left, and one group is no partition",
  ).toEqual([]);
});

const STEPS = 32;

for (const seed of [21, 22]) {
  it(`walks ${STEPS} appends, exits, restores and presses from seed ${seed}`, () => {
    const queue = storyQueue();
    const groups = new Map<string, ScreenerFilterId>(queue.map((row) => [row.id, groupOf(row)]));
    const exiting = new Set<string>();
    const isExiting = (id: string) => exiting.has(id);
    let pressed: ScreenerFilterId | null = "receipts";
    let state = seed;

    for (let step = 1; step <= STEPS; step++) {
      const mark = `seed ${seed} step ${step}`;
      let action: number;
      [state, action] = draw(state, 4);
      const rows = queue.map(asRow);

      if (action === 0) {
        let dest: ScreenerFilterId;
        [state, dest] = draw(state, 6);
        const group = (["ohbox", "reads", "receipts", "screened", "spam", "none"] as const)[dest];
        const id = `added-${step}`;
        queue.push(group === "none" ? { id, ai: null } : { id, ai: { dest: group } });
        groups.set(id, group);
      } else if (action === 1) {
        const waiting = queue.filter((row) => !exiting.has(row.id));
        if (waiting.length > 0) {
          let slot: number;
          [state, slot] = draw(state, waiting.length);
          exiting.add(waiting[slot].id);
        }
      } else if (action === 2) {
        const gone = [...exiting];
        if (gone.length > 0) {
          let slot: number;
          [state, slot] = draw(state, gone.length);
          exiting.delete(gone[slot]);
        }
      } else {
        const open = FILTER_ORDER.filter((id) => tally(groups, exiting)[id] > 0);
        if (open.length > 0) {
          let slot: number;
          [state, slot] = draw(state, open.length);
          pressed = open[slot];
        }
      }

      // Every action is checked against the tally counted independently.
      const live = queue.filter((row) => !exiting.has(row.id));
      const counts = filterCounts(live, isExiting);
      const expected = tally(groups, exiting);
      for (const id of FILTER_ORDER) {
        expect(counts[id], `${mark}: the ${id} total`).toBe(expected[id]);
      }
      const open = FILTER_ORDER.filter((id) => expected[id] > 0);
      const choices = filterChoices(counts);
      if (open.length > 1) {
        expect([...choices], `${mark}: the groups offered, in order, when at least two survive`).toEqual(
          open,
        );
      } else {
        expect([...choices], `${mark}: fewer than two groups is no partition`).toEqual([]);
      }
      const expectedActive = pressed === null ? null : expected[pressed] > 0 ? pressed : null;
      expect(activeFilterOf(pressed, counts), `${mark}: the standing filter or its clearing`).toBe(
        expectedActive,
      );
      // A released filter stays null until the next press.
      pressed = activeFilterOf(pressed, counts);
    }
  });
}
