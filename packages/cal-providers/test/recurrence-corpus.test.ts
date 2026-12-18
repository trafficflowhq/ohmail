import { expect, it } from "vitest";
import { cases, runCell } from "./support/recurrence-corpus.js";
import expected from "./support/recurrence-corpus.expected.json";
import legacy from "./support/recurrence-corpus.legacy.json";

const cells = (["google", "microsoft", "caldav:local"] as const).flatMap(cases);
const name = (cell: (typeof cells)[number]) => [cell.place, cell.shape, cell.date].join(" ");
const original: Record<string, string> = { ...expected, ...legacy };
it("covers each editor shape and records only named refusals", () => {
  const names = new Set(cells.map(name));
  expect(names.size).toBe(528);
  expect(Object.keys(original)).toHaveLength(348);
  expect(Object.keys(expected)).toHaveLength(262);
  for (const id of Object.keys(legacy)) expect(Object.hasOwn(expected, id)).toBe(false);
  for (const [id, word] of Object.entries(original)) {
    expect(names.has(id)).toBe(true);
    expect(["create/repeat_unsupported", "split/version_stale", "delete/version_stale"]).toContain(word);
  }
});
for (const fixes of [false, true]) {
  const results: Record<string, string> = fixes ? expected : original;
  it.each(cells)(`fixes ${fixes} $place $shape $date`, async (cell) => {
    const id = name(cell);
    const outcome = await runCell(cell, fixes);
    expect(outcome).toBe(results[id] ?? "agrees");
  });
}
