import { expect, it } from "vitest";
import type { WriteAnswer } from "../../src/port.js";

const cases = [
  [405, "read_only"],
  [408, "timeout"],
  [409, "version_stale"],
  [422, "field_unwritable"],
  [423, "unavailable"],
  [425, "timeout"],
] as const;

export function writeStatuses(
  provider: string,
  now: number,
  attempt: (status: number, fixes: boolean, wait: string) => Promise<WriteAnswer>,
) {
  it.each(cases)("reports write status %i as %s", async (status, reason) => {
    expect(await attempt(status, true, "120")).toEqual({
      ok: false,
      reason,
      retryAfterMs: status === 423 ? 120000 : null,
    });
  });
  it("keeps the original write statuses with fixes off", async () => {
    for (const [status] of cases) {
      expect(await attempt(status, false, "120")).toEqual({
        ok: false,
        reason: provider === "caldav" && status === 422 ? "field_unwritable" : "unknown",
        retryAfterMs: null,
      });
    }
  });
  it.each(["120", new Date(now + 120000).toUTCString()])(
    "waits for Retry-After %s on a throttled write",
    async (wait) => {
      expect(await attempt(429, true, wait)).toEqual({
        ok: false,
        reason: "throttled",
        retryAfterMs: 120000,
      });
    },
  );
}
