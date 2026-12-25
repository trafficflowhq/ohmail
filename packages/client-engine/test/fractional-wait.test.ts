import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RATE_LIMIT_WAIT_MAX_MS,
  RETRYING_READ_ATTEMPTS,
  retryAfterMsOf,
  retryingRead,
} from "../src/adapters/retrying-read.js";

/**
 * A FRACTIONAL `Retry-After` — the seconds spelling may carry a fraction ("1.5"), which is a
 * whole number of milliseconds only when multiplied. Reading it through the date parser gave 0,
 * so the read hammered the server the instant it was told to wait. These cases drive the one
 * parse with no network and no wall clock.
 */

const withHeader = (header: string | null, status = 503): Response =>
  new Response("", {
    status,
    ...(header === null ? {} : { headers: { "retry-after": header } }),
  });

/** Every wait the wrapper asked for, and no time actually spent. */
function recorder(): { waits: number[]; waitFor: (ms: number) => Promise<void> } {
  const waits: number[] = [];
  return { waits, waitFor: async (ms) => { waits.push(ms); } };
}

afterEach(() => { vi.restoreAllMocks(); });

describe("the fractional seconds spelling of Retry-After", () => {
  it("is read as milliseconds, rounded up", () => {
    expect(retryAfterMsOf(withHeader("1.5"))).toBe(1500);
    expect(retryAfterMsOf(withHeader("2.007"))).toBe(2007);
    expect(retryAfterMsOf(withHeader("0.0001"))).toBe(1);
  });

  it("is waited out by the retrying read, once, before the second answer", async () => {
    const rec = recorder();
    const answers = [withHeader("1.5", 429), new Response("{\"items\":[]}", { status: 200 })];
    let asked = 0;
    const read = retryingRead(async () => { asked++; return answers.shift()!; }, {
      waitFor: rec.waitFor,
      attempts: RETRYING_READ_ATTEMPTS,
    });

    const res = await read("/local/mailboxes/connections");

    expect(rec.waits).toEqual([1500]);
    expect(asked).toBe(2);
    expect(res.status).toBe(200);
  });

  it("past the request-window ceiling the first answer goes back as it is", async () => {
    const rec = recorder();
    let asked = 0;
    const first = withHeader("60.1", 429);
    const read = retryingRead(async () => { asked++; return first; }, {
      waitFor: rec.waitFor,
      attempts: RETRYING_READ_ATTEMPTS,
    });

    const res = await read("/local/mailboxes/connections");

    expect(rec.waits).toEqual([]);
    expect(asked).toBe(1);
    expect(res).toBe(first);
    // What the ceiling means, in the fraction's own terms: just over a minute is already out.
    expect(60.1 * 1000).toBeGreaterThan(RATE_LIMIT_WAIT_MAX_MS);
  });

  it("leaves whole seconds and HTTP dates as they were", () => {
    const frozen = Date.parse("2026-09-10T12:00:00.000Z");
    vi.spyOn(Date, "now").mockReturnValue(frozen);

    expect(retryAfterMsOf(withHeader("2"))).toBe(2000);

    const when = new Date(frozen + 3000);
    expect(retryAfterMsOf(withHeader(when.toUTCString()))).toBe(3000);
  });
});