import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { publicPath } from "./support/public-root.mjs";

it("keeps failed siblings distinct and records only positive passes as recovery evidence", () => {
  const result = spawnSync(process.execPath, [publicPath("github/scripts/case-report.mjs"), "sqlite", "-"], {
    encoding: "utf8",
    input: JSON.stringify({
      numFailedTests: 2, numPassedTests: 1, success: false, testResults: [{
        name: resolve("test/one.test.ts"), status: "failed",
        assertionResults: ["failed", "failed", "passed", "pending"].map((status, i) => ({
          status, ancestorTitles: ["outer", "inner"], title: "case " + i, failureMessages: ["private trace " + i],
        })),
      }],
    }),
  });
  expect(result.status).toBe(0);
  expect(result.stdout).not.toContain("private trace");
  const lines = result.stdout.trim().split("\n").map((line) => JSON.parse(line.slice("CASE_REPORT ".length)));
  expect(lines.flatMap((r) => r.failed ?? []).map((r) => r.name)).toEqual(["outer > inner > case 0", "outer > inner > case 1"]);
  expect(lines.flatMap((r) => r.passed ?? [])).toHaveLength(1);
  expect(lines.at(-1)).toMatchObject({ project: "sqlite", end: true, failures: 2, passes: 1 });
});
