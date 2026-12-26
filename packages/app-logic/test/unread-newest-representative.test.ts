/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { useDevicePaint, useLocalPass } from "../src/search/local-pass.js";
import { NO_NARROWING } from "../src/search/question.js";

/**
 * In the wordless mirror fallback every letter scores nothing, so the fallback is ordered newest first before the
 * fold: the newest unread reply stands for its conversation, not the oldest one.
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

function paint(sort: Parameters<typeof useDevicePaint>[1]): readonly string[] {
  const { result } = renderHook(() => {
    const pass = useLocalPass(engine, "", null, true);
    return useDevicePaint(pass.result, sort, [], false, { ...NO_NARROWING, unread: true }, null);
  });
  return result.current.shown.map((hit) => hit.message.id);
}

describe("the wordless fallback orders newest first before folding", () => {
  it("under relevance the newest unread reply stands for its conversation", () => {
    expect(paint("relevance")).toEqual(["c", "b"]);
  });

  it("under date the same pair of rows shows", () => {
    expect(paint("date_desc")).toEqual(["c", "b"]);
  });

  it("the mirror is left as it stands, oldest first", () => {
    paint("relevance");
    paint("date_desc");
    expect(mirror.map((message) => message.id)).toEqual(["a", "b", "c"]);
  });
});
