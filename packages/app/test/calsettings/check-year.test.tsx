/** @vitest-environment jsdom */
/**
 * An old calendar account check must show the year it belongs to, not only the day and weekday it shares
 * with today. Read through the same words a settings line uses.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { useWhen } from "../../src/calsettings/when.js";
import { Words } from "../support/range-world.js";

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe("year of an old calendar check", () => {
  it("names the year for a check from years before, in both languages", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-16T12:00:00Z"));

    const en = renderHook(() => useWhen(), {
      wrapper: ({ children }) => <Words>{children}</Words>,
    });
    const de = renderHook(() => useWhen(), {
      wrapper: ({ children }) => <Words lang="de">{children}</Words>,
    });

    const old = en.result.current("2020-11-16T12:00:00Z");
    const oldDe = de.result.current("2020-11-16T12:00:00Z");
    expect(old).toContain("2020");
    expect(oldDe).toContain("2020");

    const nowEn = en.result.current("2026-11-16T12:00:00Z");
    expect(nowEn).toBe("13:00");
    expect(en.result.current("2026-11-15T12:00:00Z")).not.toContain("2026");
    expect(en.result.current(null)).toBeNull();
    expect(en.result.current("not a day")).toBeNull();
  });

  it("reads the day on the reader's own clock", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-01T12:00:00Z"));
    const en = renderHook(() => useWhen(), {
      wrapper: ({ children }) => <Words>{children}</Words>,
    });
    expect(en.result.current("2025-12-31T23:30:00Z")).toBe("00:30");
    expect(en.result.current("2025-12-31T23:30:00Z")).not.toContain("2025");
  });
});
