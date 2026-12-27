import { afterEach, describe, expect, it, vi } from "vitest";
import { retryAfterIn } from "../src/adapters/retrying-read.js";

/**
 * A slow proxy can answer a throttled read with the longest wait it saw across a joined
 * Retry-After list. Each field reads seconds or a whole date; the weekday a date carries belongs
 * to the date that follows, and one field is still a wait.
 */

const atNoonOnTheSixth = (): void => {
  vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 6, 12));
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the longest wait when a proxy joins a date and seconds", () => {
  it("takes the longer of a weekday-joined date and seconds, in either order", () => {
    atNoonOnTheSixth();
    expect(retryAfterIn("5, Sun, 6 Dec 2026 12:01:30 GMT")).toBe(90_000);
    expect(retryAfterIn("Sun, 6 Dec 2026 12:01:30 GMT, 120")).toBe(120_000);
  });

  it("reads a bare asctime, a dashed date and empty fields beside seconds", () => {
    atNoonOnTheSixth();
    expect(retryAfterIn("Sun Dec  6 12:01:30 2026, 120")).toBe(120_000);
    expect(retryAfterIn("5, Sunday, 06-Dec-26 12:01:30 GMT")).toBe(90_000);
    expect(retryAfterIn("5, , 10")).toBe(10_000);
    expect(retryAfterIn("1.5, 3")).toBe(3_000);
  });
});