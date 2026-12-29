import type { EmailAddress, EngineMessage } from "@ohmail/wire";
import { compoundForms } from "@trafficflow/core/search-rank";
import { describe, expect, it, vi } from "vitest";
import { SearchIndex } from "@ohmail/client-engine";

/** Repeated people must be tokenized once per build, and every answer stays the same. */

vi.mock("@trafficflow/core/search-rank", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@trafficflow/core/search-rank")>();
  return { ...actual, compoundForms: vi.fn(actual.compoundForms) };
});

const spy = vi.mocked(compoundForms);

function person(i: number): EmailAddress {
  return { name: `Project Team ${i}`, address: `team${i}@office.example` };
}

function letter(id: string, from: EmailAddress, to: EmailAddress[], cc: EmailAddress[]): EngineMessage {
  return {
    id, accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null, subject: "Project meeting",
    from, to, cc, date: "2026-09-01T09:00:00.000Z", folder: "INBOX", snippet: "Please check the revised agenda",
    unread: false, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: "2026-09-01T09:00:00.000Z",
  };
}

/** Twelve letters over five people: From alternates, To is always the third, odd rows Cc the fourth and fifth. */
function rows12(): EngineMessage[] {
  const people = Array.from({ length: 5 }, (_, i) => person(i));
  return Array.from({ length: 12 }, (_, n) =>
    letter(`m${n}`, people[n % 2], [people[2]], n % 2 === 1 ? [people[3], people[4]] : []),
  );
}

function readerOf(rows: EngineMessage[]): Parameters<typeof SearchIndex.build>[0] {
  return { list: () => rows } as unknown as Parameters<typeof SearchIndex.build>[0];
}

/** Only person strings carry "@": subject and snippet never do. */
function personCalls(): number {
  return spy.mock.calls.filter(([text]) => text.includes("@")).length;
}

describe("repeated people in a build", () => {
  it("tokenizes each distinct person once on the plain build", () => {
    spy.mockClear();
    SearchIndex.build(readerOf(rows12()));
    expect(personCalls()).toBe(5);
  });

  it("tokenizes each distinct person once on the sliced build", async () => {
    spy.mockClear();
    const index = await SearchIndex.buildSliced(readerOf(rows12()), { sliceMs: 0, yieldTo: async () => {} });
    expect(index).not.toBeNull();
    expect(personCalls()).toBe(5);
  });

  it("answers the same as repeated adds", async () => {
    const rows = rows12();
    const reference = new SearchIndex();
    for (const m of rows) reference.add(m);
    const plain = SearchIndex.build(readerOf(rows));
    const sliced = await SearchIndex.buildSliced(readerOf(rows), { sliceMs: 0, yieldTo: async () => {} });
    for (const built of [plain, sliced]) {
      expect(built).not.toBeNull();
      for (const query of ["team1", "revised", "team3@office.ex"]) {
        expect(built?.search(query)).toEqual(reference.search(query));
      }
      const who = person(3).address;
      expect(built?.messagesWith(who, "to")).toEqual(reference.messagesWith(who, "to"));
    }
  });

  it("keeps two names of one address apart", () => {
    const shared = "shared@office.example";
    const index = SearchIndex.build(
      readerOf([
        letter("first", { name: "Rowan", address: shared }, [], []),
        letter("second", { name: "Linden", address: shared }, [], []),
      ]),
    );
    expect(index.search("linden").items.map((h) => h.message.id)).toEqual(["second"]);
  });
});