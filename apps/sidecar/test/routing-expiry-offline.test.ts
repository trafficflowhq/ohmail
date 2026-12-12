import { expect, it, vi } from "vitest";
import { expireRoutingApprovalsPass } from "@ohmail/organizer/routing-approval-expiry";
import { createSidecar } from "../src/engine.js";
import { loadLocalRoster } from "../src/identity.js";
import { temporaryStore } from "./_datadir.js";

vi.mock("@ohmail/organizer/routing-approval-expiry", () => ({ expireRoutingApprovalsPass: vi.fn() }));
vi.mock("../src/identity.js", async (load) => ({
  ...await load<typeof import("../src/identity.js")>(),
  loadLocalRoster: vi.fn(),
}));

it("continues a partial standalone cleanup across offline starts and leaves a hosted replica alone", async () => {
  const { dataDir, dispose } = await temporaryStore("routing-offline-");
  const start = (organizerKind: "local" | "cloud") => createSidecar({
    organizerKind, dataDir, machineName: "offline",
    imap: { host: "imap.invalid", port: 993, secure: true, auth: { user: "local" } },
  });
  const offline = new Error("offline");
  const roster = vi.mocked(loadLocalRoster).mockRejectedValue(offline);
  const pass = vi.mocked(expireRoutingApprovalsPass).mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await expect(start("local")).rejects.toBe(offline);
    expect(pass).toHaveBeenCalledOnce();
    await expect(start("cloud")).rejects.toBe(offline);
    await vi.advanceTimersByTimeAsync(60000);
    expect(pass).toHaveBeenCalledOnce();

    // Let the retry run while the new launch still has the store open.
    roster.mockImplementationOnce(async () => {
      expect(pass).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(60000);
      throw offline;
    });
    await expect(start("local")).rejects.toBe(offline);
    expect(pass).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
    dispose();
  }
});
