/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { expect, it } from "vitest";
import { monthsOf } from "../../src/history/model.js";
import { newestDated, newestFirst } from "../../src/place-list/place-list.js";

const stamp = (year: number, month: number, day: number): string =>
  new Date(Date.UTC(year, month, day)).toISOString();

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
    updatedAt: stamp(2025, 0, 1),
    ...over,
  };
}

/* Four rows: one whose date does not parse, one at the epoch itself, one with no date at all, one older. */
const broken = row("broken", { date: "broken" });
const epoch = row("epoch", { date: stamp(1970, 0, 1) });
const undated = row("undated", { date: null });
const older = row("older", { date: stamp(1968, 4, 5) });

it("an unparseable date stands with the letters that carry none, not with the epoch", () => {
  const byArrival = [broken, epoch, older, undated].sort(newestFirst);
  expect(byArrival.map((m) => m.id)).toEqual(["epoch", "older", "broken", "undated"]);
  expect(monthsOf(byArrival, "UTC")).toEqual([
    { month: "1970-01", start: 0, count: 1 },
    { month: "1968-05", start: 1, count: 1 },
    { month: null, start: 2, count: 2 },
  ]);
  const byDate = [broken, epoch, older, undated].sort(newestDated);
  expect(byDate.map((m) => m.id)).toEqual(["epoch", "older", "broken", "undated"]);
});

it("the arrival leads the arrival sort, never the letter's own date", () => {
  const arrived = row("undated", { date: null, sortAt: stamp(2026, 0, 1) });
  const byArrival = [arrived, broken, epoch, older].sort(newestFirst);
  expect(byArrival.map((m) => m.id)).toEqual(["undated", "epoch", "older", "broken"]);
  const byDate = [arrived, broken, epoch, older].sort(newestDated);
  expect(byDate.map((m) => m.id)).toEqual(["epoch", "older", "broken", "undated"]);
});
