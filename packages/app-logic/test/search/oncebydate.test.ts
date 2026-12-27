/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { useDevicePaint, useLocalPass } from "../../src/search/local-pass.js";
import { NO_NARROWING } from "../../src/search/question.js";

/**
 * The wordless fallback is already sorted newest first. The paint under date_desc must draw that very array, so
 * the second sort of tens of thousands of hits is skipped; a copied or reordered result still gets sorted, and
 * its input is left alone.
 */
const at = (day: number): string => new Date(Date.UTC(2026, 11, day)).toISOString();

const mirror: EngineMessage[] = [
  { id: "a", threadId: "pair", date: at(1), unread: true },
  { id: "b", threadId: "other", date: at(2), unread: true },
  { id: "c", threadId: "pair", date: at(3), unread: true },
].map(
  (message) =>
    ({
      folder: "INBOX",
      hasAttachments: false,
      from: { name: null, address: "p@example.test" },
      to: [],
      cc: [],
      labels: [],
      triage: null,
      ...message,
    }) as unknown as EngineMessage,
);

const engine = {
  subscribe: () => () => {},
  placementStamp: () => 1,
  searchIndexRevision: () => 1,
  warmSearchIndex: () => Promise.resolve(),
  read: () => ({ stampExcept: () => 1, list: () => mirror }),
} as unknown as Parameters<typeof useLocalPass>[0];

describe("the paint reuses the fallback's newest-first order", () => {
  it("under date_desc the drawn rows are the fallback's own array", () => {
    const { result } = renderHook(() => {
      const pass = useLocalPass(engine, "", null, true);
      const paint = useDevicePaint(
        pass.result,
        "date_desc",
        [],
        false,
        { ...NO_NARROWING, unread: true },
        null,
      );
      return { pass, paint };
    });
    expect(result.current.paint.merged).toBe(result.current.pass.result!.items);
    expect(result.current.paint.shown.map((hit) => hit.message.id)).toEqual(["c", "b"]);
  });

  it("a copied result with reversed items is sorted, and the copy is untouched", () => {
    const { result } = renderHook(() => useLocalPass(engine, "", null, true));
    const own = result.current.result!;
    const copied = { ...own, items: [...own.items].reverse() };
    const paint = renderHook(() =>
      useDevicePaint(copied, "date_desc", [], false, { ...NO_NARROWING, unread: true }, null),
    );
    expect(paint.result.current.merged.map((hit) => hit.message.id)).toEqual(["c", "b", "a"]);
    expect(copied.items.map((hit) => hit.message.id)).toEqual(["a", "b", "c"]);
  });
});
