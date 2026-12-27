import { describe, expect, it } from "vitest";
import { measuredCosts } from "./support/ci-shards.mjs";
import { joined, parted, workers, type Report } from "./support/side-by-side.mjs";

const row = (name: string, startTime: number, endTime: number) => ({ name: `/r/${name}`, startTime, endTime });
const report = (failed: number, ...rows: ReturnType<typeof row>[]): Report => ({
  numTotalTests: rows.length, numFailedTests: failed, success: failed === 0, startTime: rows[0]!.startTime, testResults: rows,
});

describe("a shard's files side by side", () => {
  it("keeps every file that shares a service, judges a speed or starts a browser out of the run with others", () => {
    const alone = [
      "packages/services/test/search-budget.pg.test.ts",
      "packages/core/test/mime.test.ts",
      "apps/server/test/http-adapter.test.ts",
      "apps/webapp/test/compose-reload/queued.test.ts",
    ];
    const free = "packages/core/test/tombstone-instanceless-candidates.test.ts";
    expect(parted([alone[0]!, free, ...alone.slice(1)])).toEqual({ beside: [free], alone });
  });

  it("adds the two reports up, and one red run makes the whole red", () => {
    const both = joined(report(1, row("a", 0, 30), row("b", 0, 10)), report(0, row("c", 50, 60)), 20, false);
    expect([both.numTotalTests, both.numFailedTests, both.success, both.startTime]).toEqual([3, 1, false, 0]);
    expect(both.testResults.map((r) => r.name)).toEqual(["/r/a", "/r/b", "/r/c"]);
  });

  it("says red in the report too when a run ended red for another reason than a test", () => {
    const both = joined(report(0, row("a", 0, 1)), null, 5, false);
    expect([both.numFailedTests, both.success]).toEqual([0, false]);
  });

  it("charges a file that ran beside others its share of the time they took together", () => {
    const both = joined(report(0, row("a", 0, 30), row("b", 0, 10)), report(0, row("c", 50, 60)), 20);
    expect([...measuredCosts("/r", [both])]).toEqual([["a", 15], ["b", 5], ["c", 30]]);
  });

  it("leaves a core to vitest and never runs more than four", () => {
    expect([1, 2, 4, 32].map(workers)).toEqual([1, 1, 3, 4]);
  });
});
