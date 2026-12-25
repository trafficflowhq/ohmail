import { describe, expect, it } from "vitest";
import { retryingRead } from "@ohmail/client-engine";

/**
 * A 429 whose proxy joined two Retry-After fields. `headers.get` yields one string
 * ("5, 5"), the shared parser reads it as a date and finds nothing, so today the read
 * is handed back with no wait. The longer field is what both refusals point at.
 */

const refusal = (fields: string[]): Response => {
  const res = new Response("{}", { status: 429 });
  for (const field of fields) res.headers.append("retry-after", field);
  return res;
};

const ok = (): Response => new Response("{\"items\":[]}", { status: 200 });

/** Every wait the wrapper asked for, and no wall clock anywhere. */
function recorder(): { waits: number[]; waitFor: (ms: number) => Promise<void> } {
  const waits: number[] = [];
  return { waits, waitFor: async (ms) => { waits.push(ms); } };
}

describe("a 429 with two Retry-After fields", () => {
  it("waits the interval of a repeated field once, then has its answer", async () => {
    const rec = recorder();
    const answers = [refusal(["5", "5"]), ok()];
    let asked = 0;
    const read = retryingRead(async () => { asked++; return answers.shift()!; }, { waitFor: rec.waitFor });

    const res = await read("/sync");

    expect(res.status).toBe(200);
    expect(asked, "the read was asked twice — the refusal and the answer").toBe(2);
    expect(rec.waits).toEqual([5_000]);
  });

  it("waits the larger of two different fields", async () => {
    const rec = recorder();
    const answers = [refusal(["3", "8"]), ok()];
    let asked = 0;
    const read = retryingRead(async () => { asked++; return answers.shift()!; }, { waitFor: rec.waitFor });

    const res = await read("/sync");

    expect(res.status).toBe(200);
    expect(asked).toBe(2);
    expect(rec.waits).toEqual([8_000]);
  });

  it("still waits a single field as today", async () => {
    const rec = recorder();
    const answers = [refusal(["5"]), ok()];
    let asked = 0;
    const read = retryingRead(async () => { asked++; return answers.shift()!; }, { waitFor: rec.waitFor });

    const res = await read("/sync");

    expect(res.status).toBe(200);
    expect(asked).toBe(2);
    expect(rec.waits).toEqual([5_000]);
  });

  it("hands back a joined field above the limit without waiting or retrying", async () => {
    const rec = recorder();
    let asked = 0;
    const read = retryingRead(async () => { asked++; return refusal(["3", "61"]); }, { waitFor: rec.waitFor });

    const res = await read("/sync");

    /* The 429 limit reads the whole wait, joined or not: an hourly rule is its caller's to say. */
    expect(res.status).toBe(429);
    expect(asked).toBe(1);
    expect(rec.waits).toEqual([]);
  });
});