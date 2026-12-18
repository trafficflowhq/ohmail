import { expect, it } from "vitest";
import { createLogger } from "@trafficflow/core/mail";
import { anchorRun, reportAnchorFailure } from "../src/thread-anchor-run.js";
import { tailStageRunner } from "../src/tail-stage.js";

it("keeps the failed repair step and cancellation on the worker fault without mail data", async () => {
  const lines: string[] = [];
  const log = createLogger({ service: "worker", sink: (line) => lines.push(line) });
  const runner = tailStageRunner(() => {
    throw new Error("unexpected shard fault");
  });
  let failure: unknown;
  await runner.runTailStage(
    "cycle.threadJoinHealPass",
    "database",
    () =>
      anchorRun(log, async (step) => {
        step("roots");
        step("reverse");
        throw Object.assign(new Error("private subject"), { code: "57014" });
      }),
    (err) => {
      failure = err;
      reportAnchorFailure(log, "example-account", err);
    },
  );
  expect(failure).toMatchObject({ op: "threadRepair.reverse", name: "ThreadRepair_reverse" });
  expect(lines).toHaveLength(2);
  expect(lines.join("")).not.toMatch(/private subject|droppedFields|messageId|address/);
  expect(JSON.parse(lines[0]!)).toMatchObject({
    event: "thread_anchor_repair_pass",
    repairOutcome: "failed",
    scanned: 0,
    examined: 0,
    changed: 0,
    durationBucket: expect.any(String),
  });
  expect(JSON.parse(lines[1]!)).toMatchObject({
    event: "thread_anchor_repair_failed",
    accountId: "example-account",
    repairStep: "reverse",
    errorClass: "ThreadRepair_reverse",
    causeCode: "57014",
  });
});

it("keeps settled visits quiet and distinguishes busy, page and cleanup turns", async () => {
  const lines: string[] = [];
  const log = createLogger({ service: "worker", sink: (line) => lines.push(line) });
  await anchorRun(log, async (step) => {
    step("cursor");
    step("audit");
  });
  expect(lines).toHaveLength(0);
  for (const outcome of ["busy", "page", "cleanup"] as const) {
    await anchorRun(log, async (_step, progress) => {
      progress({ scanned: 0, examined: 0, changed: 0 }, outcome);
    });
  }
  expect(lines.map((line) => JSON.parse(line).repairOutcome)).toEqual(["busy", "page", "cleanup"]);
  expect(lines.join("")).not.toMatch(/accountId|droppedFields/);
});
