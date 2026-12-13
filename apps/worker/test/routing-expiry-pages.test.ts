import { expect, it, vi } from "vitest";
import { cycleTailSection } from "../src/start/cycle-tail.js";
import type { WorkerScope } from "../src/start/scope.js";
import { TAIL_SECTION_PLAN } from "../src/cycle-tail-plan.js";
import { expireRoutingApprovalsPass } from "@ohmail/organizer/routing-approval-expiry";

vi.mock("../src/cycle-tail-plan.js", () => ({ TAIL_SECTION_PLAN: [{name:"routing_approval_expiry"}] }));
vi.mock("@ohmail/organizer/routing-approval-expiry", () => ({ expireRoutingApprovalsPass: vi.fn() }));

it("pages disconnected accounts, retries unfinished work and retires the scan", async () => {
  const rows = Array.from({ length: 51 }, (_, index) => ({ id: String(index) }));
  const limit = vi.fn((count: number) => rows.splice(0, count));
  const query = { from: () => query, where: () => query, orderBy: () => Object.assign(Promise.resolve(rows), { limit }) };
  const pass = vi.mocked(expireRoutingApprovalsPass).mockResolvedValue(true).mockResolvedValueOnce(false);
  let turn: Promise<void> | undefined;
  const scope = {
    selection: {}, config: {}, runtimes: new Map(), suggestOwedHints: new Set(),
    roster: { select: () => query }, forAccount: () => ({ db: {} }),
    serialize: (work: () => Promise<void>) => (turn = work()),
    log: { error: vi.fn(), info: vi.fn() },
    runTailStage: async (name: string, _kind: string, work: () => Promise<void>) => {
      if (name.includes("ApprovalExpiry") || name.includes("RoutingApprovals") || name.endsWith("routing_approval_expiry")) await work();
    },
  } as unknown as WorkerScope;
  cycleTailSection(scope);
  const page = async () => {
    scope.tailWalk = { section: TAIL_SECTION_PLAN.findIndex(s => s.name === "routing_approval_expiry"),
      accounts: [], list: null, turns: 0, sectionMs: TAIL_SECTION_PLAN.map(() => 0) } as unknown as WorkerScope["tailWalk"];
    scope.kickTail();
    await turn;
  };
  await page();
  expect(limit).toHaveBeenCalledWith(50);
  expect(pass).toHaveBeenCalledTimes(50);
  await page();
  await page();
  await page();
  expect(pass.mock.calls.map(call => call[1]).filter(id => id === "0")).toHaveLength(2);
  expect(new Set(pass.mock.calls.map(call => call[1])).size).toBe(51);
  expect(pass).toHaveBeenCalledTimes(52);
  expect(limit).toHaveBeenCalledTimes(2);
});
