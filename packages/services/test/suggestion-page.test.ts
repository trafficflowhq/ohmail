import { describe, it, expect, vi, beforeEach } from "vitest";
import { changeLog } from "@trafficflow/db";
import { materializeScreenerSuggestion } from "../src/dto/screener-suggestion.js";
import { SyncService } from "../src/sync-service.js";
import type { ServiceContext } from "../src/context.js";
import type { ScreenerSuggestionDTO } from "@ohmail/wire";

vi.mock("../src/dto/screener-suggestion.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/dto/screener-suggestion.js")>()),
  materializeScreenerSuggestion: vi.fn(),
}));

const NOW = new Date("2026-12-28T08:00:00.000Z");
const ACCOUNT = "acct-catching-up-suggestions";
const svc = new SyncService();
const read = vi.mocked(materializeScreenerSuggestion);
/** Failed suggestions, as the delta's own materializer answers them. "rowan" reads nothing. */
const failedDTO = (id: string): ScreenerSuggestionDTO => ({
  id, messageId: `msg-${id}`, senderKey: `${id}@example.org`, decision: "hold",
  destination: "ohmail/Screener", spam: false, confidence: 0, failed: true,
  boughtAt: NOW.toISOString(), updatedAt: NOW.toISOString(), actRefusedAt: null, actRefusal: null,
});
const FIXTURES: Record<string, ScreenerSuggestionDTO> = { alder: failedDTO("alder"), beech: failedDTO("beech") };
/* The draws: empty, one, ABBA, ACAC with C missing, ABCABC. */
const SEQUENCES: string[][] = [
  [], ["alder"], ["alder", "beech", "beech", "alder"], ["alder", "rowan", "alder", "rowan"],
  ["alder", "beech", "rowan", "alder", "beech", "rowan"],
];

const row = (id: string, seq: number, op: string) => ({
  accountId: ACCOUNT, seq: BigInt(seq), entityType: "screener_suggestion", entityId: id,
  op, meta: null, createdAt: NOW,
});

function ctxFor(rows: ReturnType<typeof row>[]): ServiceContext {
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: () => (table === changeLog
          ? { orderBy: () => ({ limit: async () => rows }) }
          : []),
      }),
    }),
  };
  return {
    db, accountId: ACCOUNT, userId: null, now: () => NOW, requestId: "suggestion-read",
  } as unknown as ServiceContext;
}

/* First-appearance op per id: the first row creates, the later ones update. */
const firstOps = (seq: string[]): string[] => {
  const seen = new Set<string>();
  return seq.map((id) => { const op = seen.has(id) ? "update" : "create"; seen.add(id); return op; });
};

const page = (ids: string[]): ReturnType<SyncService["getChanges"]> => {
  const ops = firstOps(ids);
  return svc.getChanges(ctxFor(ids.map((id, i) => row(id, i + 1, ops[i]!))), {});
};

beforeEach(() => {
  read.mockReset();
  read.mockImplementation(async (_db, _accountId, id) => FIXTURES[id] ?? null);
});

describe("a catching-up page reads each screening suggestion once", () => {
  it("carries the sequences with creates, updates and tombstones", async () => {
    for (const seq of SEQUENCES) {
      read.mockClear();
      const result = await page(seq);
      const ops = firstOps(seq);
      const creates: unknown[] = []; const updates: unknown[] = []; const deletes: unknown[] = [];
      seq.forEach((id, i) => {
        const base = { type: "screener_suggestion", id, seq: i + 1, updatedAt: NOW.toISOString() };
        if (FIXTURES[id] === undefined) deletes.push({ ...base, op: "delete" });
        else if (ops[i] === "create") creates.push({ ...base, op: ops[i], entity: FIXTURES[id]! });
        else updates.push({ ...base, op: ops[i], entity: FIXTURES[id]! });
      });
      expect(result.changes.moves, "no moves").toHaveLength(0);
      expect(result.hasMore).toBe(false);
      expect(result.cursor).toBe(svc.encodeCursor(BigInt(seq.length)));
      expect(result.changes.creates).toEqual(creates);
      expect(result.changes.updates).toEqual(updates);
      expect(result.changes.deletes).toEqual(deletes);
      expect(read.mock.calls.map((c) => c[2]), "reader in first-appearance order")
        .toEqual([...new Set(seq)]);
    }
  });

  it("reads again on the next page and never merges two change records", async () => {
    const first = await page(["alder"]);
    const second = await page(["alder"]);
    expect(read, "one read per page").toHaveBeenCalledTimes(2);
    for (const result of [first, second]) {
      expect(result.changes.updates, "no update").toHaveLength(0);
      expect(result.changes.creates).toEqual([{ type: "screener_suggestion", op: "create", id: "alder",
        seq: 1, updatedAt: NOW.toISOString(), entity: FIXTURES.alder! }]);
    }
  });
});