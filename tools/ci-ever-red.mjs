// node tools/ci-ever-red.mjs <last day, year-month-day> <file> ... > test/support/ci-ever-red.json
// The test files that a line of these ledgers names with a day of the fourteen up to the last day. A release runs them;
// what was red longer ago is the nightly's. Written anew before a release: a list with no file makes the release run whole.
import { readFileSync } from "node:fs";
import { testFiles } from "../test/support/ci-shards.mjs";

const [last, ...inputs] = process.argv.slice(2);
const end = Date.parse(last ?? "");
if (!inputs.length || Number.isNaN(end))
  throw new Error("Give the last day and a file containing test paths");
const recent = (year, month, day) => {
  const age = (end - Date.UTC(year, month - 1, day)) / 86_400_000;
  return age >= 0 && age <= 14;
};
const files = new Set(testFiles());
const found = new Set();
for (const input of inputs) {
  for (const line of readFileSync(input, "utf8").split("\n")) {
    if (![...line.matchAll(/\b(20\d\d)-?(\d\d)-?(\d\d)(?!\d)/g)].some(([, y, m, d]) => recent(+y, +m, +d)))
      continue;
    for (const path of line.match(/\b(?:(?:apps|packages)\/[\w.-]+\/)?test\/[\w@./+-]+\.test\.tsx?\b/g) ?? [])
      if (files.has(path)) found.add(path);
  }
}
console.log(JSON.stringify([...found].sort(), null, 2));
