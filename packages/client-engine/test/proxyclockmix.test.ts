import { afterEach, describe, expect, it, vi } from "vitest";
import { retryAfterMsOf } from "../src/adapters/retrying-read.js";

/**
 * Two proxies or a gate and the server can each add a Retry-After, so the answer arrives as one
 * joined list. A date field carries its weekday and the comma inside it: the joined parse must
 * read a weekday with the date that follows, as one field, or a seconds-plus-date list is lost.
 */

/** A minute and a half past noon UTC on the twenty-seventh of December in two thousand twenty-six. */
const WHEN = "Sun, 27 Dec 2026 12:01:30 GMT";

const fixedAtNoon = (): void => {
  vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 27, 12));
};

const refusalOf = (fields: string[]): Response => {
  const res = new Response("{}", { status: 503 });
  for (const field of fields) res.headers.append("retry-after", field);
  return res;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a joined list of proxies' and server's delays", () => {
  it("takes the longest field of a seconds-and-date list, in either order", () => {
    fixedAtNoon();
    expect(retryAfterMsOf(refusalOf(["5", WHEN]))).toBe(90_000);
    expect(retryAfterMsOf(refusalOf([WHEN, "120"]))).toBe(120_000);
  });

  it("reads a lone date field as it always did", () => {
    fixedAtNoon();
    expect(retryAfterMsOf(refusalOf([WHEN]))).toBe(90_000);
  });
});