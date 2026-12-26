import { describe, expect, it } from "vitest";
import { retryingRead } from "@ohmail/client-engine";

/**
 * Two proxies each add a Retry-After, and either field may carry a fraction ("1.5",
 * "3.75"). The joined reader today only accepts whole seconds, so a mixed pair finds
 * no interval and the read is hammered instantly. The largest field wins, fractional
 * or not.
 */

const refusal = (status: number, fields: string[]): Response => {
  const res = new Response("{}", { status });
  for (const field of fields) res.headers.append("retry-after", field);
  return res;
};

const ok = (): Response => new Response("{\"items\":[]}", { status: 200 });

/** Every wait the wrapper asked for, and no wall clock anywhere. */
function recorder(): { waits: number[]; waitFor: (ms: number) => Promise<void> } {
  const waits: number[] = [];
  return { waits, waitFor: async (ms) => { waits.push(ms); } };
}

describe("a joined Retry-After with fractional fields", () => {
  it("waits the larger fraction on a 429, then has its answer", async () => {
    const rec = recorder();
    const answers = [refusal(429, ["1.5", "3"]), ok()];
    let asked = 0;
    const read = retryingRead(async () => { asked++; return answers.shift()!; }, { waitFor: rec.waitFor });

    const res = await read("/sync");

    expect(res.status).toBe(200);
    expect(asked).toBe(2);
    expect(rec.waits).toEqual([3_000]);
  });

  it("waits the larger fraction on a 503, then has its answer", async () => {
    const rec = recorder();
    const answers = [refusal(503, ["2", "3.75"]), ok()];
    let asked = 0;
    const read = retryingRead(async () => { asked++; return answers.shift()!; }, { waitFor: rec.waitFor });

    const res = await read("/sync");

    expect(res.status).toBe(200);
    expect(asked).toBe(2);
    expect(rec.waits).toEqual([3_750]);
  });

  it("hands back a joined pair past the request-window ceiling untouched", async () => {
    const rec = recorder();
    const first = refusal(429, ["60.1", "2"]);
    let asked = 0;
    const read = retryingRead(async () => { asked++; return first; }, { waitFor: rec.waitFor });

    const res = await read("/sync");

    expect(res).toBe(first);
    expect(asked).toBe(1);
    expect(rec.waits).toEqual([]);
  });

  it("still waits the larger of two whole-second fields", async () => {
    const rec = recorder();
    const answers = [refusal(429, ["3", "8"]), ok()];
    let asked = 0;
    const read = retryingRead(async () => { asked++; return answers.shift()!; }, { waitFor: rec.waitFor });

    const res = await read("/sync");

    expect(res.status).toBe(200);
    expect(asked).toBe(2);
    expect(rec.waits).toEqual([8_000]);
  });
});