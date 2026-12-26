import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { resurfacedFocus } from "../src/selectors.js";

/**
 * An older mirror copy: a row with no sortAt, no arrivedAt and a null date — every clock the
 * row dates by is absent. The tie rule (the larger id wins) must still pick the same letter
 * whatever order the members arrive in; before this, an undated pair fell to list order and
 * resurfacedFocus([a, b]) opened a where the rule says b.
 */
function undated(id: string, over: Partial<EngineMessage> = {}): EngineMessage {
  return {
    id, accountId: "a", mailboxId: "mb", threadId: "T", messageIdHeader: null,
    subject: `s-${id}`, from: { name: "N", address: "a@example.invalid" },
    to: [], cc: [], date: null, folder: "INBOX", snippet: "", unread: false,
    hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: "2026-09-11T08:00:00.000Z",
    ...over,
  };
}

describe("resurfacedFocus with no timestamps at all", () => {
  it("opens on the larger id whichever way the undated pair is listed", () => {
    const a = undated("a");
    const b = undated("b");
    expect(resurfacedFocus([a, b]).id).toBe("b");
    expect(resurfacedFocus([b, a]).id).toBe("b");
  });

  it("a dated letter stays ahead of undated ones even when its date is before the epoch", () => {
    const a = undated("a", { date: "1969-12-31T23:00:00Z" });
    const b = undated("b");
    expect(resurfacedFocus([a, b]).id).toBe("a");
    expect(resurfacedFocus([b, a]).id).toBe("a");
  });
});