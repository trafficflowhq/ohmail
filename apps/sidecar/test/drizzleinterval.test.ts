import { describe, expect, it, vi } from "vitest";
import { startCloudWake } from "../src/cloud-wake.js";

/**
 * A throttled `/events` dial redials on the pause the server named — including when the
 * `Retry-After` line carries several delays at once: the longest wins, a comma-separated
 * seconds list and a date field both count.
 */

/** Dial against a standing 429 with the given `Retry-After`; assert the boundary of the pause. */
async function dialsAtBoundary(retryAfter: string, delayMs: number): Promise<void> {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 28, 12));
  let dials = 0;
  const wake = startCloudWake({
    auth: {
      authedFetch: async () => {
        dials += 1;
        return new Response(null, { status: 429, headers: { "retry-after": retryAfter } });
      },
    },
    onWake: vi.fn(),
  });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(dials, "the first dial never went out").toBe(1);
    await vi.advanceTimersByTimeAsync(delayMs - 1);
    expect(dials, "redialed before the named pause ran out").toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(dials, "the pause ran out without a redial").toBe(2);
  } finally {
    wake.stop();
    vi.useRealTimers();
  }
}

describe("startCloudWake with a combined Retry-After", () => {
  it("honours the longer pause in a comma-separated seconds list", async () => {
    await dialsAtBoundary("90, 180", 180_000);
  });

  it("counts the date field beside the seconds in the list", async () => {
    await dialsAtBoundary("120, Mon, 28 Dec 2026 12:04:00 GMT", 240_000);
  });

  it("a single seconds value still retries at its own length", async () => {
    await dialsAtBoundary("90", 90_000);
  });
});