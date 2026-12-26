/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { expect, it } from "vitest";
import { monthsOf } from "../../src/history/model.js";

function row(id: string, over: Partial<Pick<EngineMessage, "date" | "sortAt">>): EngineMessage {
  return {
    id,
    accountId: "acct",
    mailboxId: "box",
    threadId: null,
    messageIdHeader: null,
    subject: "",
    from: { name: null, address: "someone@example.org" },
    to: [],
    cc: [],
    date: null,
    folder: "INBOX",
    snippet: "",
    unread: false,
    hasAttachments: false,
    attachmentCount: 0,
    sensitivity: {
      sensitive: false,
      category: null,
      no_ai: false,
      no_forward: false,
      no_kb: false,
      priority: false,
    },
    triage: null,
    labels: [],
    remoteContent: "none",
    updatedAt: new Date(Date.UTC(2025, 0, 1)).toISOString(),
    ...over,
  };
}

it("keeps the four digits of a short year in both branches of the month key", () => {
  // First row takes the zoned path (zone not yet checked), the second the fast path.
  const newer = row("newer", { date: "0999-11-14T12:00:00Z" });
  const older = row("older", { date: "0999-10-10T12:00:00Z" });
  expect(monthsOf([newer, older], "UTC")).toEqual([
    { month: "0999-11", start: 0, count: 1 },
    { month: "0999-10", start: 1, count: 1 },
  ]);
});

it("still places a letter with no date by its arrival", () => {
  const byArrival = row("byArrival", { date: null, sortAt: "2026-12-01T00:00:00Z" });
  expect(monthsOf([byArrival], "UTC")).toEqual([{ month: "2026-12", start: 0, count: 1 }]);
});
