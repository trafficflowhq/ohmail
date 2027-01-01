import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cycleTailSection } from "../src/start/cycle-tail.js";
import { tailStageRunner } from "../src/tail-stage.js";
import type { WorkerScope } from "../src/start/scope.js";

/**
 * THE HOURLY MAINTENANCE LETS MAIL THROUGH BETWEEN ITS STEPS. It was one slice: eleven steps with their own limits of ten
 * to a hundred and twenty seconds each, and the visits of every mailbox share its queue. Where object storage was slow, a
 * letter that had just arrived waited over six minutes for the last of them. The walk, its queue entry and the runner are
 * the product's; only what a step does is stood in for.
 */
const done = vi.hoisted(() => [] as string[]);
const STEP_MS = 30_000;
const step = vi.hoisted(() => (name: string, answer: unknown = 0) => async () => {
  await vi.advanceTimersByTimeAsync(30_000);
  done.push(name);
  // One step that answers for its own failure, one whose failure only the walk catches.
  if (name === "draft files" || name === "refunds") throw new Error(`${name}: away`);
  return answer;
});

vi.mock("../src/cycle-tail-plan.js", () => ({
  TAIL_SECTION_PLAN: [{ name: "global_maintenance", need: "clock", passes: ["global_maintenance"] }],
}));
vi.mock("@trafficflow/db", async (load) => ({
  ...(await load<typeof import("@trafficflow/db")>()),
  pruneIdempotencyKeys: step("request keys"),
}));
vi.mock("@trafficflow/db/cloud", async (load) => ({
  ...(await load<typeof import("@trafficflow/db/cloud")>()),
  pruneErasedBearers: step("erased bearers"),
  pruneErasedNotices: step("erased notices"),
  pruneAuthThrottle: step("sign-in throttle"),
  sweepExpiredStagingFor: step("expired files", { deleted: 0, pages: 0, drained: true, stoppedBy: null, failedPages: 0 }),
  sweepDraftFiles: step("draft files"),
  reconcileStagingOrphansFor: step("orphans", { scanned: 0, orphans: 0, deleted: 0, unrecognised: 0, pages: 0, stoppedBy: null, complete: true }),
}));
vi.mock("../src/refund-obligation-drain.js", () => ({ refundObligationDrainPass: step("refunds") }));
vi.mock("../src/retention-prune.js", async (load) => ({
  ...(await load<typeof import("../src/retention-prune.js")>()),
  pruneWorkerSendFingerprints: step("send claims"),
  retentionPrunePass: step("retention"),
  signInRetentionPass: step("sign-in records"),
}));

const STEPS = [
  "request keys", "erased bearers", "erased notices", "sign-in throttle", "refunds", "send claims",
  "expired files", "draft files", "orphans", "retention", "sign-in records",
];

/** The worker's one queue, as `start/queue.ts` builds it, under the real walk. */
function worker(stagingStorage: object | null) {
  let queue: Promise<unknown> = Promise.resolve();
  const serialize = <T,>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  };
  const runner = tailStageRunner(() => undefined);
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const scope = {
    selection: { shards: 1, shardIndex: 0 }, config: {}, runtimes: new Map(), suggestOwedHints: new Set(),
    dutyMailboxes: [], dutyAccounts: [], roster: {}, forAccount: () => ({ db: {} }), log,
    runTailStage: runner.runTailStage, tailFaultNote: runner.tailFaultNote, noteDatabaseFault: vi.fn(),
    serialize, maintenanceDue: () => true, stopped: false, stagingStorage, kickCycle: vi.fn(), wakeAccount: vi.fn(),
  } as unknown as WorkerScope;
  cycleTailSection(scope);
  const settled = async () => { for (let last; last !== queue;) { last = queue; await last; } };
  return { scope, serialize, settled, log };
}

describe("the hourly maintenance lets mail through", () => {
  beforeAll(() => { vi.useFakeTimers({ now: Date.UTC(2027, 0, 1) }); });
  afterAll(() => { vi.useRealTimers(); });

  it("a visit waits for one step at most, and every step still runs once, a failed one too", async () => {
    done.length = 0;
    const w = worker({});
    const waits: number[] = [];
    const before: number[] = [];
    // A mailbox asks for its visit over and over while the maintenance stands in the queue.
    const ask = (): void => {
      const at = Date.now();
      void w.serialize(async () => {
        waits.push(Date.now() - at);
        before.push(done.length);
        if (done.length < STEPS.length) ask();
      });
    };
    w.scope.kickTail();
    ask();
    await w.settled();
    expect(done).toEqual(STEPS);
    expect(before).toEqual(STEPS.map((_, i) => i + 1));
    expect(Math.max(...waits), "a visit waited for more than one step").toBeLessThanOrEqual(STEP_MS);
    const [, line] = w.log.info.mock.calls.find(([event]) => event === "cycle_phases")!;
    expect(line.sections, "the walk's line names where its time went").toEqual([{ section: "global_maintenance", ms: STEPS.length * STEP_MS }]);
  });

  it("without a staging bucket the three storage steps are left out with one line", async () => {
    done.length = 0;
    const w = worker(null);
    w.scope.kickTail();
    await w.settled();
    expect(done).toEqual(STEPS.filter((name) => !["expired files", "draft files", "orphans"].includes(name)));
    expect(w.log.info.mock.calls.filter(([event]) => event === "attachment_staging_sweep_skipped")).toHaveLength(1);
  });
});
