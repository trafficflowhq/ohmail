import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { SearchIndex } from "../src/search.js";

/**
 * A typed compound whose subject already carries it should not pay for the recipient strings:
 * the subject is checked first, and only letters the subject does not answer build `people`.
 * The read counts below are the whole point — a subject hit must read `to` zero times.
 */

const BASE = {
  accountId: "acct",
  mailboxId: "mb",
  threadId: null,
  messageIdHeader: null,
  to: [],
  cc: [],
  folder: "ohmail/News",
  unread: false,
  hasAttachments: false,
  attachmentCount: 0,
  sensitivity: {
    sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false,
  },
  triage: null,
  labels: [],
  remoteContent: "none",
  updatedAt: "2026-09-08T12:00:00.000Z",
} satisfies Partial<EngineMessage>;

function msg(o: { id: string; subject: string; from?: string; snippet?: string }): EngineMessage {
  return {
    ...BASE,
    id: o.id,
    subject: o.subject,
    from: { name: null, address: o.from ?? "someone@mail.test" },
    to: [{ name: null, address: "colleague@else.test" }],
    snippet: o.snippet ?? "",
    date: "2026-09-01T09:00:00.000Z",
  };
}

/** Every read of a message's `to` is counted; the counter is reset after indexing. */
function counted(m: EngineMessage) {
  const to = m.to;
  let reads = 0;
  return {
    message: { ...m, get to() { reads++; return to; } },
    reset: () => { reads = 0; },
    reads: () => reads,
  };
}

function corpus() {
  const rows = [
    counted(msg({ id: "a", subject: "Status project.example", from: "desk@project.example" })),
    counted(msg({ id: "b", subject: "Project notes", from: "desk@project.example" })),
    counted(msg({ id: "c", subject: "Project notes", snippet: "project.example" })),
    counted(msg({ id: "d", subject: "Project notes" })),
  ];
  const index = new SearchIndex();
  for (const row of rows) index.add(row.message);
  for (const row of rows) row.reset();
  return { rows, index };
}

describe("a compound answered by the subject skips the recipients", () => {
  it("answers from the subject and reads `to` only for the letters it cannot", () => {
    const { rows, index } = corpus();
    const res = index.search("project.exa");
    const toReads = rows.map((row) => row.reads());
    expect(res.items.map((hit) => hit.message.id)).toEqual(["a", "b", "c"]);
    expect(res.items.map((hit) => hit.score)).toEqual([3 * 0.7, 2 * 0.7, 1 * 0.7]);
    for (const hit of res.items) {
      expect(hit.matches).toEqual([{ token: "project.exa", term: "project.exa", fuzzy: false }]);
    }
    expect(toReads).toEqual([0, 1, 1, 1]);
  });

  it("gives the subject score first place even though the sender also carries the domain", () => {
    const { index } = corpus();
    const res = index.search("project.exa");
    expect(res.similar).toEqual([]);
    expect(res.tier).toBe("exact");
    expect(res.items[0]!.message.id).toBe("a");
    expect(res.items[0]!.score).toBe(3 * 0.7);
  });
});