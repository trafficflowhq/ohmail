import { describe, expect, it, vi } from "vitest";
import { settleFolderDelete } from "../../src/folder/RailSeat.js";

describe("folder delete completion", () => {
  it("drains the authoritative delete promptly instead of waiting for the slow poll", async () => {
    let present = true;
    const syncOnce = vi.fn(async () => {
      present = false;
    });
    const engine = {
      syncOnce,
      verbRead: () => ({
        get: <T>(_kind: string, _id: string): T | undefined => (present ? ({} as T) : undefined),
      }),
    };
    const started = performance.now();
    await settleFolderDelete(engine, "folder-1");
    const elapsed = performance.now() - started;
    expect(syncOnce).toHaveBeenCalledTimes(1);
    expect(elapsed).toBeLessThan(1_000);
  });
});
