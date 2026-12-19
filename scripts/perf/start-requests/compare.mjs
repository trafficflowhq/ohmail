// Read the counting proxy's normalized navigation records. Never print a
// request or header, even on a mismatch. Compare at paint, before the work
// which can still leave the browser during the next second.
import { readFileSync } from "node:fs";

// Accept the paired web output of the launch-bytes tool as a separate input.
// Its cutoff includes scripts started up to 1.1 seconds after list usability.
if (process.argv[2] === "--launch") {
  const rows = JSON.parse(readFileSync(process.argv[3], "utf8"));
  console.log("| Visit | Script bytes | Pairs | Base median | Candidate median | Difference |");
  console.log("|---|---|---:|---:|---:|---:|");
  for (const visit of ["cold", "warm"]) {
    const web = rows.filter(row => row.host === "web" && row.visit === visit);
    const base = web.filter(row => row.variant === "control");
    const candidate = web.filter(row => row.variant === "candidate");
    if (!base.length || base.length !== candidate.length) throw new Error("Incomplete web launch sample");
    for (const size of ["decoded", "encoded"]) {
      const before = distribution(base, size)[0];
      const after = distribution(candidate, size)[0];
      console.log("| " + [visit, size, base.length, before, after, after - before].join(" | ") + " |");
    }
  }
  process.exit(0);
}

const groups = new Map();
for (const file of process.argv.slice(2)) {
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.startsWith('{"arm":')) continue;
    const row = JSON.parse(line);
    const group = [row.large ? "large" : "small", row.protocol, row.cold ? "cold" : "reload"].join(" | ");
    if (!groups.has(group)) groups.set(group, { base: [], off: [], on: [] });
    groups.get(group)[row.arm].push(row);
  }
}
if (!groups.size) throw new Error("No navigation records");

function distribution(rows, field) {
  const sorted = rows.map(row => row[field]).sort((a, b) => a - b);
  if (!sorted.every(Number.isFinite)) throw new Error("Missing measurement");
  const percentile = p => {
    const offset = p * (sorted.length - 1);
    const lo = sorted[Math.floor(offset)];
    const hi = sorted[Math.ceil(offset)];
    return Number((lo + (hi - lo) * (offset % 1)).toFixed(1));
  };
  return [percentile(0.5), percentile(0.9), percentile(0.25) + "–" + percentile(0.75)];
}

function ledger(row, unordered) {
  const reads = row.log.slice(0, row.pre).map((path, i) => JSON.stringify([path, row.headers[i]]));
  return JSON.stringify(unordered ? reads.sort() : reads);
}

// The balanced sample has the same weight for each protocol and fixture.
for (const phase of ["cold", "reload"]) {
  const pooled = { base: [], off: [], on: [] };
  for (const [key, arms] of groups) {
    if (!key.endsWith(phase)) continue;
    for (const arm of Object.keys(arms)) pooled[arm].push(...arms[arm]);
  }
  if (pooled.base.length) groups.set("pooled | both | " + phase, pooled);
}
const comparison = [];
console.log("| Fixture | HTTP | Start | Arm | n | Row median ms | p90 | IQR ms | API by row | Through 1.1 s | SQL by row | SQL through 1.1 s | Bytes to row median | p90 | IQR bytes |");
console.log("|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const [group, arms] of [...groups].sort()) {
  const { base, off, on } = arms;
  for (const [arm, rows] of Object.entries(arms)) {
    if (!rows.length || rows.length !== base.length) throw new Error("Incomplete arm");
    const ranges = ["pre", "post", "rowSql", "sql"].map(field => {
      const values = rows.map(row => row[field]);
      return Math.min(...values) + "–" + Math.max(...values);
    });
    const fields = [group, arm, rows.length, ...distribution(rows, "t"), ...ranges, ...distribution(rows, "b")];
    console.log("| " + fields.join(" | ") + " |");
  }
  if (group.startsWith("pooled")) continue;
  const matches = key => {
    const seen = new Set(base.map(key));
    return off.filter(row => seen.has(key(row))).length;
  };
  const delta = distribution(base, "t")[0] - distribution(on, "t")[0];
  comparison.push([
    group, off.length, matches(row => ledger(row, false)), matches(row => ledger(row, true)),
    matches(row => row.rowSql), matches(row => JSON.stringify([ledger(row, false), row.rowSql])),
    off.filter(row => row.log.some(path => path.startsWith("/bootstrap"))).length,
    on.filter(row => row.cached).length, delta, (100 * delta / distribution(base, "t")[0]).toFixed(1),
  ]);
}
console.log("\n| Fixture | HTTP | Start | n | Order and headers | Multiset and headers | SQL | Both order and SQL | Off probes | Cached on | Median saved ms | Saved % |");
console.log("|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const fields of comparison) console.log("| " + fields.join(" | ") + " |");

// Keep proxy totals above. A reload can also have work from the outgoing
// document. Report browser attribution separately and compare a fixed window
// so that an earlier paint cannot hide a later transfer.
if ([...groups.values()].some(arms => arms.base.some(row => "documentPre" in row))) {
  console.log("\n| Fixture | HTTP | Start | Arm | Current document max by row | Other loaders max by row | Bytes at five seconds median | p90 |");
  console.log("|---|---|---|---|---:|---:|---:|---:|");
  for (const [group, arms] of [...groups].sort()) {
    for (const [arm, rows] of Object.entries(arms)) {
      const counts = ["documentPre", "outgoingPre"].map(field => {
        const values = rows.map(row => row[field]);
        if (!values.every(Number.isSafeInteger)) throw new Error("Incomplete document attribution");
        return Math.max(...values);
      });
      const [median, high] = distribution(rows, "windowBytes");
      console.log("| " + [group, arm, ...counts, median, high].join(" | ") + " |");
    }
  }
}
