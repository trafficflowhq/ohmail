/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { expect, it, vi } from "vitest";
import { newestFirst } from "../../src/place-list/place-list.js";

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

it("parses each row's arrival once, and re-parses only when its arrival changes", () => {
  /* Built before the spy stands: only the sort's own parsing is counted. */
  const a = row("a", { date: isoUtc(2026), sortAt: isoUtc(2026) });
  const b = row("b", { date: isoUtc(2030), sortAt: isoUtc(2026) });
  const c = row("c", { date: isoUtc(2025) });
  const d = row("d", {});
  const real = Date.parse;
  const parse = vi.fn(real);
  Date.parse = parse;
  try {
    const first = [b, d, c, a].sort(newestFirst).map((m) => m.id);
    const second = [b, d, c, a].sort(newestFirst).map((m) => m.id);
    expect(first).toEqual(["a", "b", "c", "d"]);
    expect(second).toEqual(["a", "b", "c", "d"]);
    expect(parse).toHaveBeenCalledTimes(3);

    Object.assign(b, { sortAt: isoUtc(2027) });
    expect([b, a].sort(newestFirst).map((m) => m.id)).toEqual(["b", "a"]);
    expect(parse).toHaveBeenCalledTimes(4);
  } finally {
    Date.parse = real;
  }
});
