import { describe, expect, it, vi } from "vitest";
import { retryingRead, retryAfterMsOf, retryAfterIn } from "@ohmail/client-engine";

/**
 * A 429 whose joined Retry-After ("120, 5") names more than the in-place wait limit:
 * the wrapper hands the answer back unwaited, and the caller still deserves the
 * interval the server named. The joined parse lives in the shared parser, so
 * retryAfterMsOf reads it too.
 */

const refusal = (): Response => {
  const res = new Response("{}", { status: 429 });
  res.headers.append("retry-after", "120");
  res.headers.append("retry-after", "5");
  return res;
};

describe("a joined Retry-After above the wait limit", () => {
  it("gives the caller the longest named interval, without the read waiting", async () => {
    const waitFor = vi.fn(async (_ms: number) => {});
    let asked = 0;
    const read = retryingRead(async () => { asked++; return refusal(); }, { waitFor });

    const res = await read("/sync");

    /* The wait limit is the wrapper's rule; the caller reads the number itself. */
    expect(res.status).toBe(429);
    expect(asked).toBe(1);
    expect(waitFor).not.toHaveBeenCalled();
    expect(retryAfterMsOf(res)).toBe(120_000);
  });

  it("reads a fractional joined list, and keeps a zero", () => {
    expect(retryAfterIn("1.5, 3")).toBe(3_000);
    expect(retryAfterIn("0")).toBe(0);
  });
});