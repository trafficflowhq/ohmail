import { expect, it, vi } from "vitest";
import { accountPassesSection } from "../src/engine-account-passes.js";
import { rosterStartSection } from "../src/engine-roster-start.js";
import type { EngineScope } from "../src/engine-scope.js";
import { expireRoutingApprovalsPass } from "@ohmail/organizer/routing-approval-expiry";

vi.mock("@ohmail/organizer/routing-approval-expiry", () => ({ expireRoutingApprovalsPass: vi.fn() }));
vi.mock("../src/identity.js", () => ({
  endLegacyOrganizerPauses: async () => [],
  loadLocalRoster: async () => { throw new Error("offline"); },
}));

it("continues a partial standalone cleanup across offline starts and leaves a hosted replica alone", async () => {
  vi.useFakeTimers();
  try {
    const pass = vi.mocked(expireRoutingApprovalsPass).mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true);
    const start = async (organizerKind: string) => {
      const scope = { organizerKind, world: { accountId: "local" }, now: () => new Date(), log: vi.fn() } as unknown as EngineScope;
      accountPassesSection(scope, {} as never);
      await expect(rosterStartSection(scope, {} as never)).rejects.toThrow("offline");
      return scope;
    };
    const first = await start("local");
    expect(pass).toHaveBeenCalledOnce();
    first.stopping = true;
    await start("cloud");
    await vi.advanceTimersByTimeAsync(60000);
    expect(pass).toHaveBeenCalledOnce();
    await start("local");
    await vi.advanceTimersByTimeAsync(60000);
    expect(pass).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});
