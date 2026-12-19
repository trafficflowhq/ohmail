import { expect, it, vi } from "vitest";
import { repairThreadAnchors } from "@trafficflow/core/adapters/drizzle-repo";
import { cycleTailSection } from "../src/start/cycle-tail.js";
import type { WorkerScope } from "../src/start/scope.js";

vi.mock("../src/cycle-tail-plan.js", () => ({ TAIL_SECTION_PLAN: [{ name: "thread_join_heal" }] }));
vi.mock("@trafficflow/core/adapters/drizzle-repo", async (importOriginal) => ({
  ...await importOriginal<typeof import("@trafficflow/core/adapters/drizzle-repo")>(),
  repairThreadAnchors: vi.fn(),
}));

it("alternates thread repair slices with cleanup and stops queuing after a failed turn", async () => {
  const repair = vi.mocked(repairThreadAnchors)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce(new Error("repair interrupted"));
  const queue: Array<() => Promise<void>> = [];
  const scope = {
    selection: {}, config: {}, dutyAccounts: ["account"], suggestOwedHints: new Set(),
    joinHealWalk: { due: () => false },
    forAccount: () => ({ db: {} }),
    log: { info: vi.fn(), error: vi.fn() },
    serialize: async (work: () => Promise<void>) => { queue.push(work); },
    runTailStage: async (_name: string, _kind: string, work: () => Promise<void>, fail: (err: unknown) => void) => {
      await work().catch(fail);
    },
  } as unknown as WorkerScope;
  // Clear startup jitter while staying inside the first minute before the merge audit.
  const now = vi.spyOn(Date, "now").mockReturnValue(0);
  try {
    cycleTailSection(scope);
    now.mockReturnValue(2000);
    scope.tailWalk = { section: 0, accounts: scope.dutyAccounts, list: null, turns: 0, sectionMs: [0] } as unknown as WorkerScope["tailWalk"];
    scope.kickTail();
    for (const mode of ["slice", "cleanup", "slice"]) {
      expect(queue).toHaveLength(1);
      await queue.shift()!();
      expect(repair.mock.calls.at(-1)?.[5]).toBe(mode);
    }
    expect(repair).toHaveBeenCalledTimes(3);
    expect(queue).toHaveLength(0);
  } finally {
    now.mockRestore();
  }
});
