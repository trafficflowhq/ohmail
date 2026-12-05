import { describe, expect, it } from "vitest";
import { retryableAbandonedIds } from "../src/state/live";

describe("abandoned outbox work", () => {
  it("returns each retryable row once per completed drain", () => {
    const rows = [
      { id: "move-1", retryable: true },
      { id: "send-1", retryable: false },
      { id: "tag-1", retryable: true },
    ] as const;
    expect(retryableAbandonedIds(rows, new Set(["tag-1"]))).toEqual(["move-1"]);
  });
});
