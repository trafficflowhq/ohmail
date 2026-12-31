/** One whole-scope count is formatted once: the heading and the line beneath it share one number. */
import { describe, expect, it, vi } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { saidOf } from "../../src/search/verdict-words.js";

const t = Object.assign(
  (key: string, values?: { readonly total?: string }) =>
    values?.total === undefined ? key : `${key} ${values.total}`,
  { rich: (key: string) => key, has: () => true },
);

const model = (verdict: SearchListModel["verdict"], found: number): SearchListModel =>
  ({
    verdict,
    indexing: false,
    storeIndexing: null,
    bounded: null,
    cutShort: false,
    found,
  }) as unknown as SearchListModel;

/** Counts the number-formatter constructions while `run` goes, restoring the spy after. */
function underSpy<T>(run: () => T): { constructions: number; result: T } {
  const spy = vi.spyOn(Intl, "NumberFormat");
  try {
    const result = run();
    return { constructions: spy.mock.calls.length, result };
  } finally {
    spy.mockRestore();
  }
}

describe("one whole-scope count, formatted once", () => {
  it("builds the formatter once for an about count and says it on the line", () => {
    const verdict: SearchListModel["verdict"] = {
      kind: "matched",
      scope: "whole",
      count: { kind: "about", n: 1234 },
      near: false,
      waitedMs: null,
    };
    const { constructions, result } = underSpy(() => saidOf(model(verdict, 1234), t as never, "en"));
    expect(constructions).toBe(1);
    expect(result.count).toBe("1,234");
    expect(result.lines).toEqual([{ say: "saidAbout 1,234" }]);
  });

  it("formats the atLeast count once in German", () => {
    const verdict: SearchListModel["verdict"] = {
      kind: "matched",
      scope: "whole",
      count: { kind: "atLeast", n: 1234 },
      near: false,
      waitedMs: null,
    };
    const { constructions, result } = underSpy(() => saidOf(model(verdict, 1234), t as never, "de"));
    expect(constructions).toBe(1);
    expect(result.count).toBe("saidCountAtLeast 1.234");
    expect(result.lines).toEqual([{ say: "saidAtLeast 1.234" }]);
  });

  it("gives the number alone for an exact count", () => {
    const verdict: SearchListModel["verdict"] = {
      kind: "matched",
      scope: "whole",
      count: { kind: "exact", n: 1234 },
      near: false,
      waitedMs: null,
    };
    const { constructions, result } = underSpy(() => saidOf(model(verdict, 1234), t as never, "en"));
    expect(constructions).toBe(1);
    expect(result.count).toBe("1,234");
    expect(result.lines).toEqual([]);
  });

  it("gives zero and no lines when nothing matched", () => {
    const { constructions, result } = underSpy(() => saidOf(model({ kind: "none" }, 0), t as never, "en"));
    expect(constructions).toBe(1);
    expect(result.count).toBe("0");
    expect(result.lines).toEqual([]);
  });

  it("says at least so many while the whole mailbox is still being searched", () => {
    expect(saidOf(model({ kind: "searching" }, 13), t as never, "en").count).toBe("saidCountAtLeast 13");
    expect(saidOf(model({ kind: "searching" }, 0), t as never, "en").count).toBe("0");
  });

  it.each([
    ["only this device is asked", { kind: "device" }],
    ["the server did not answer, which a sentence below says", { kind: "unanswered", refused: false }],
  ] as const)("gives the number alone where %s", (_when, verdict) => {
    expect(saidOf(model(verdict, 13), t as never, "en").count).toBe("13");
  });
});
