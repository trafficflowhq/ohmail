import { describe, it, expect, vi, beforeEach } from "vitest";
import { changeLog } from "@trafficflow/db";
import { materialize } from "../src/dto/materialize.js";
import { SyncService } from "../src/sync-service.js";
import type { ServiceContext } from "../src/context.js";

vi.mock("../src/dto/materialize.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/dto/materialize.js")>()),
  materialize: vi.fn(),
}));

const NOW = new Date("2026-12-27T09:00:00.000Z");
const ACCOUNT = "acct-reading-the-arrangement";
const svc = new SyncService();
const read = vi.mocked(materialize);

/** Two live arrangements on this install and one mailbox whose document is gone. */
const FIXTURES: Record<string, Record<string, unknown>> = {
  cedar: { mailboxId: "cedar", rules: [], updatedAt: NOW.toISOString() },
  birch: { mailboxId: "birch", rules: [], updatedAt: NOW.toISOString() },
};

const row = (id: string, seq: number) => ({
  accountId: ACCOUNT, seq: BigInt(seq), entityType: "mailbox_profile", entityId: id,
  op: "update", meta: null, createdAt: NOW,
});

/** The sequences from the finding: empty, one, ABBA, ACAC with the C gone, eight of one. */
const SEQUENCES: string[][] = [
  [], ["cedar"], ["cedar", "birch", "birch", "cedar"],
  ["cedar", "maple", "cedar", "maple"],
  Array.from({ length: 8 }, () => "cedar"),
];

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
    db, accountId: ACCOUNT, userId: null, now: () => NOW, requestId: "arrangement-read",
  } as unknown as ServiceContext;
}

const page = (ids: string[]): ReturnType<SyncService["getChanges"]> =>
  svc.getChanges(ctxFor(ids.map((id, i) => row(id, i + 1))), {});

beforeEach(() => {
  read.mockReset();
  read.mockImplementation(async (_db, _accountId, _type, id) => FIXTURES[id] ?? null);
});

describe("a catching-up page reads each mailbox arrangement once", () => {
  it("carries the sequences with the right entities and tombstones", async () => {
    for (const seq of SEQUENCES) {
      const result = await page(seq);
      expect(result.changes.creates, "no creates").toHaveLength(0);
      expect(result.changes.moves, "no moves").toHaveLength(0);
      expect(result.hasMore).toBe(false);
      expect(result.cursor).toBe(svc.encodeCursor(BigInt(seq.length)));
      expect(result.changes.updates).toEqual(seq.flatMap((id, i) => id === "maple" ? [] : [{
        type: "mailbox_profile", op: "update", id, seq: i + 1,
        updatedAt: NOW.toISOString(), entity: FIXTURES[id]!,
      }]));
      expect(result.changes.deletes).toEqual(seq.flatMap((id, i) => id === "maple"
        ? [{ type: "mailbox_profile", op: "delete", id, seq: i + 1, updatedAt: NOW.toISOString() }]
        : []));
    }
  });

  it("reads each mailbox once per page in first-appearance order, and rereads on the next", async () => {
    await page(["cedar", "birch", "birch", "cedar"]);
    expect(read.mock.calls.map((c) => c[3])).toEqual(["cedar", "birch"]);
    read.mockClear();

    await page(["cedar", "maple", "cedar", "maple"]);
    expect(read.mock.calls.map((c) => c[3])).toEqual(["cedar", "maple"]);
    read.mockClear();

    await page(Array.from({ length: 8 }, () => "cedar"));
    expect(read.mock.calls.map((c) => c[3])).toEqual(["cedar"]);
  });
});