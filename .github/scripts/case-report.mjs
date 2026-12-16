// Compact records in the job log. Never emit assertion values, stacks or passing test titles.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative } from "node:path";

const hash = (s) => createHash("sha256").update(s).digest("hex");
const emit = (record) => console.log("CASE_REPORT " + JSON.stringify(record));
const [project, source] = process.argv.slice(2);
const raw = readFileSync(source === "-" ? 0 : source, "utf8");
if (project === "plan") {
  const fields = Object.fromEntries(raw.trim().split("\n").map((line) => {
    const i = line.indexOf("=");
    return [line.slice(0, i), line.slice(i + 1)];
  }));
  if (fields.scope === "whole") {
    const shards = (key) => JSON.parse(fields[key]).map((entry) => entry.shard);
    emit({ project, suite: shards("shards"), sqlite: shards("sqlite"), alone: JSON.parse(fields.alone) });
  }
} else {
  const report = JSON.parse(raw);
  const passed = [];
  let failures = 0;
  let suites = 0;
  for (const file of report.testResults) {
    const path = relative(process.cwd(), file.name);
    if (!path || path.startsWith("..")) throw new Error("file outside checkout");
    let red = false;
    function fail(title, detail) {
      const name = /@|:\/\/|[\r\n\t]|[A-Za-z0-9_-]{40,}/.test(title) ? "case-" + hash(title) : title;
      const signature = hash(detail.replaceAll(process.cwd(), ".").replace(/:\d+:\d+\b/g, ""));
      emit({ project, failed: [{ path, name, id: hash(path + "\n" + title), signature }] });
    }
    for (const test of file.assertionResults) {
      const title = [...test.ancestorTitles, test.title].join(" > ");
      if (test.status === "passed") passed.push(hash(path + "\n" + title));
      if (test.status === "failed") {
        fail(title, test.failureMessages.join("\n"));
        failures++;
        red = true;
      }
    }
    if (!red && file.status === "failed") {
      fail("[file setup or teardown]", file.message || "suite failed");
      suites++;
    }
  }
  for (let i = 0; i < passed.length; i += 40) emit({ project, passed: passed.slice(i, i + 40) });
  if (!report.testResults.length || report.numFailedTests !== failures || report.numPassedTests !== passed.length ||
      (!report.success && !failures && !suites)) throw new Error("incomplete case report");
  emit({ project, end: true, failures: failures + suites, passes: passed.length });
}
