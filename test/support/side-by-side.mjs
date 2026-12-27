#!/usr/bin/env node
/**
 * side-by-side.mjs <report.json> <test file>...: one list of test files, in two runs of vitest and one report.
 *
 * First the files that need no shared service, several at a time. Then the rest one after another, as
 * `vitest.config.ts` says for the whole suite: they share one Postgres, one lock key, one mail server. Which is
 * which is `service-needs.mjs`'s answer, the one the suite's own gate skips by. A file that reads a clock's
 * exact time or takes a span between two of its readings judges a speed, and one that starts a browser needs
 * its cores: both stay in the second run, where nothing runs beside them.
 *
 * NOTHING IS JUDGED MORE GENTLY. Every limit is the suite's own in both runs, each file is asked once, and either
 * run's red is the whole's. A file that cannot stand beside others says so itself (`@beside: never`).
 *
 * A row of the first run carries `cost`, its share of that run's wall time, for the shard map's packing
 * (`ci-shards.mjs`): beside others its own span says too much.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classify } from "./service-needs.mjs";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const EXACT_TIME = /\bperformance\s*\.\s*now\s*\(|\bhrtime\b|\bDate\s*\.\s*now\s*\(\s*\)\s*-|-\s*Date\s*\.\s*now\s*\(/;
const BROWSER = /@playwright\/test|\bchromium\b|-in-a-browser/;
/** A file that must not have another beside it for a reason of its own names it: `@beside: never — <why>`. */
const NEVER = "@beside: never";

const relOf = (file, root) => relative(root, resolve(root, file)).split("\\").join("/");

/** The files in two lists, each in the order given. */
export function parted(files, root = ROOT) {
  const memo = new Map();
  const beside = [];
  const alone = [];
  for (const file of files) {
    const rel = relOf(file, root);
    const text = readFileSync(join(root, rel), "utf8");
    const { needs, gated, gate } = classify(rel, root, memo);
    const shared = needs.length + gated.length + gate.length > 0;
    const own = EXACT_TIME.test(text) || BROWSER.test(text) || BROWSER.test(rel) || text.includes(NEVER);
    (shared || own ? alone : beside).push(file);
  }
  return { beside, alone };
}

/** The two reports as one, the first's rows with their share of its wall time; `green` is what the runs' ends say. */
export function joined(first, second, wallMs, green = true) {
  const span = (r) => Math.max(1, r.endTime - r.startTime);
  const all = (first?.testResults ?? []).reduce((ms, r) => ms + span(r), 0);
  const beside = (first?.testResults ?? []).map((r) => ({ ...r, cost: Math.max(1, Math.round((span(r) / all) * wallMs)) }));
  const out = { ...(first ?? {}), ...(second ?? {}) };
  for (const key of new Set([...Object.keys(first ?? {}), ...Object.keys(second ?? {})]))
    if (/^num[A-Z]/.test(key)) out[key] = (first?.[key] ?? 0) + (second?.[key] ?? 0);
  // Vitest's own `success` knows its tests alone; an error outside one, or a run cut off, is in its end.
  out.success = green && (first?.success ?? true) && (second?.success ?? true);
  out.startTime = Math.min(first?.startTime ?? Infinity, second?.startTime ?? Infinity);
  out.testResults = [...beside, ...(second?.testResults ?? [])];
  return out;
}

/** How many at once: a core stays for vitest itself, and past four the runner's memory is the limit. */
export function workers(cores = availableParallelism()) {
  return Math.max(1, Math.min(4, cores - 1));
}

function vitest(files, report, extra) {
  rmSync(resolve(ROOT, report), { force: true });
  const args = ["vitest", "run", "--reporter=default", "--reporter=json", `--outputFile=${report}`, ...extra, ...files];
  const from = Date.now();
  const { status, error } = spawnSync("npx", args, { cwd: ROOT, stdio: "inherit" });
  if (error) throw error;
  const ms = Date.now() - from;
  try {
    return { read: JSON.parse(readFileSync(resolve(ROOT, report), "utf8")), code: status ?? 1, ms };
  } catch {
    process.stderr.write(`side-by-side: vitest did not finish its report ${report}\n`);
    return { read: null, code: status || 1, ms };
  }
}

function main([report, ...files]) {
  if (!report || files.length === 0 || files.includes("")) {
    process.stderr.write("usage: side-by-side.mjs <report.json> <test file>...\n");
    return 2;
  }
  mkdirSync(dirname(resolve(ROOT, report)), { recursive: true });
  const { beside, alone } = parted(files);
  const many = workers();
  process.stdout.write(`side-by-side: ${beside.length} file(s) ${many} at a time, ${alone.length} one after another\n`);
  const together = ["--fileParallelism=true", "--minWorkers=1", `--maxWorkers=${many}`];
  const first = beside.length ? vitest(beside, `${report}.beside.json`, together) : null;
  const second = alone.length ? vitest(alone, `${report}.alone.json`, []) : null;
  const code = Math.max(first?.code ?? 0, second?.code ?? 0);
  if (first?.read || second?.read)
    writeFileSync(resolve(ROOT, report), JSON.stringify(joined(first?.read, second?.read, first?.ms ?? 0, code === 0)));
  return code;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) process.exit(main(process.argv.slice(2)));
