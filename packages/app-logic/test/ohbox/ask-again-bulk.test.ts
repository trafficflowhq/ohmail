import { describe, expect, it } from "vitest";
import { askAgainBulkSentence } from "../../src/press/selection-screening.js";

describe("Ask me again batch report", () => {
  it("uses the distinct sender and letter counts from its preview", () => {
    const t = ((key: string, values: { senders: number; count: number }) =>
      `${key}:${values.senders}:${values.count}`) as never;
    expect(askAgainBulkSentence({ senders: 3, messages: 7 }, t)).toBe("screening.toastBulkAskAgain:3:7");
  });
});
