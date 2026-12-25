/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { expect, it } from "vitest";
import { monthsOf } from "../../src/history/model.js";
import { newestDated, newestFirst } from "../../src/place-list/place-list.js";

const isoUtc = (year: number): string => new Date(Date.UTC(year, 0, 1)).toISOString();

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
    updatedAt: isoUtc(2025),
    ...over,
  };
}

it("places a letter by its arrival when the header lies ahead or is gone", () => {
  const ahead = row("ahead", { date: isoUtc(2030), sortAt: isoUtc(2025) });
  const plain = row("plain", { date: isoUtc(2026), sortAt: isoUtc(2026) });
  const undated = row("undated", { date: null, sortAt: isoUtc(2027) });
  const sorted = [ahead, plain, undated].sort(newestFirst);
  expect(sorted.map((m) => m.id)).toEqual(["undated", "plain", "ahead"]);
  expect(monthsOf(sorted, "UTC")).toEqual([
    { month: "2027-01", start: 0, count: 1 },
    { month: "2026-01", start: 1, count: 1 },
    { month: "2025-01", start: 2, count: 1 },
  ]);
});

it("falls back to the date when there is no arrival, and a row with neither stands last", () => {
  const midnight = new Date(Date.UTC(2026, 0, 1)).toISOString();
  const second = row("second", { date: midnight });
  const first = row("first", { date: midnight });
  const dateless = row("dateless", {});
  const sorted = [second, first, dateless].sort(newestFirst);
  expect(sorted.map((m) => m.id)).toEqual(["first", "second", "dateless"]);
  expect(monthsOf(sorted, "America/New_York")).toEqual([
    { month: "2025-12", start: 0, count: 2 },
    { month: null, start: 2, count: 1 },
  ]);
});

it("a folder keeps the order the server pages it in: by the letter's own date", () => {
  const undated = row("undated", { date: null, sortAt: isoUtc(2026) });
  const old = row("old", { date: isoUtc(2024), sortAt: isoUtc(2024) });
  expect([undated, old].sort(newestDated).map((m) => m.id)).toEqual(["old", "undated"]);
  expect([old, undated].sort(newestFirst).map((m) => m.id)).toEqual(["undated", "old"]);
});
