import { expect, it } from "vitest";
import { cases, runCell } from "./support/recurrence-corpus.js";
import expected from "./support/recurrence-corpus.expected.json";

const cells = (["google", "microsoft", "caldav:local"] as const).flatMap(cases);
const name = (cell: (typeof cells)[number]) => [cell.place, cell.shape, cell.date].join(" ");
const results: Record<string, string> = expected;

it("covers each editor shape and records only named refusals", () => {
  const names = new Set(cells.map(name));
  expect(names.size).toBe(528);
  expect(Object.keys(results)).toHaveLength(82);
  for (const [id, word] of Object.entries(results)) {
    expect(names.has(id)).toBe(true);
    expect(["create/repeat_unsupported", "split/version_stale"]).toContain(word);
  }
});
for (const fixes of [false, true]) {
  it.each(cells)(`fixes ${fixes} $place $shape $date`, async (cell) => {
    const id = name(cell);
    const outcome = await runCell(cell, fixes);
    expect(outcome).toBe(results[id] ?? "agrees");
  });
}
