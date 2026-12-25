import type { EngineMessage } from "@ohmail/wire";
import { expect, it, vi } from "vitest";
import { monthsOf } from "../../src/history/model.js";

vi.mock("@ohmail/client-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/client-engine")>();
  return { ...actual, zonedFields: vi.fn(actual.zonedFields) };
});

const { zonedFields } = await import("@ohmail/client-engine");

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

it("skips the zone lookup for a day of the month no zone offset can move across", () => {
  const rows = [
    row("first", { date: "2026-03-27T12:00:00.000Z" }),
    row("second", { date: "2026-03-02T01:00:00.000Z" }),
    row("edge", { date: "2026-03-01T00:01:00.000Z" }),
    row("undated", {}),
  ];
  vi.mocked(zonedFields).mockClear();
  expect(monthsOf(rows, "America/New_York")).toEqual([
    { month: "2026-03", start: 0, count: 2 },
    { month: "2026-02", start: 2, count: 1 },
    { month: null, start: 3, count: 1 },
  ]);
  const days = vi.mocked(zonedFields).mock.calls.map(([when]) => when.toISOString());
  expect(days).toEqual(["2026-03-27T12:00:00.000Z", "2026-03-01T00:01:00.000Z"]);
});

it("a bad zone still throws on the first dated row", () => {
  const rows = [row("undated", {}), row("dated", { date: "2026-03-15T12:00:00.000Z" })];
  expect(() => monthsOf(rows, "Invalid/Nowhere")).toThrow();
});
