import type { EngineMessage, EngineMutation, FolderEntity } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { inverseMutations, MemoryMirrorStore, OhmailEngine, type EngineAdapter, type SyncChange } from "@ohmail/client-engine";

/**
 * EVERY ACT ON AN OLD LETTER THAT IS ON SCREEN. "Load older mail" pressed four times draws two hundred letters, and the
 * page cache holds a hundred and fifty: the first page's letters are drawn from the list's own copy. An act on one of
 * them is painted, sent and undone like any other, and what the server says of it later stands on the row.
 */
const NOW = "2026-11-15T09:00:00.000Z";
const letter = (id: string, date: string): EngineMessage => ({
  id, accountId: "a", mailboxId: "mb1", threadId: null, messageIdHeader: null, subject: `Letter ${id}`,
  from: { name: null, address: "pen-pal@example.test" }, to: [], cc: [], date, arrivedAt: date, folder: "INBOX",
  snippet: "", unread: true, hasAttachments: false, attachmentCount: 0,
  sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
  triage: null, labels: [], remoteContent: "none", updatedAt: date,
});
const CLIENTS: FolderEntity = { id: "f1", name: "Clients", mailboxId: "mb1", mailbox: "me@example.test", updatedAt: NOW };

async function drawnFourPages() {
  const sent: EngineMutation[] = [];
  let told = (m: EngineMessage): EngineMessage => m;
  const feed: SyncChange[][] = [[{ type: "folder", op: "create", id: "f1", seq: 1, updatedAt: NOW, entity: CLIENTS } as SyncChange]];
  let seq = 1;
  const adapter = {
    withdrawSend: async () => ({ outcome: "unsupported" as const }),
    fetchBody: async () => null,
    async sync() {
      const all = feed.splice(0).flat();
      const of = (op: string) => all.filter((c) => c.op === op);
      return { changes: { creates: of("create"), updates: of("update"), moves: of("move"), deletes: of("delete") }, cursor: String(seq), hasMore: false, serverTime: NOW };
    },
    async mutate(m: EngineMutation) {
      sent.push(m);
      return { changes: [], seq: null };
    },
    listMessages: async (_view: unknown, opts?: { cursor?: string | null }) => {
      const page = Number(opts?.cursor ?? 1);
      const items = Array.from({ length: 50 }, (_, i) => letter(`p${page}-${i}`, `2025-${String(12 - page).padStart(2, "0")}-10T09:00:00.000Z`));
      return { items: items.map((m) => told(m)), nextCursor: page < 4 ? String(page + 1) : null };
    },
  } as unknown as EngineAdapter;
  const engine = new OhmailEngine({ adapter, store: new MemoryMirrorStore(), storePolicy: { mode: "windowed", days: 30, minRows: 1 }, now: () => new Date(NOW) });
  await engine.start();
  const list: EngineMessage[] = [];
  for (let cursor: string | undefined; ;) {
    const page = await engine.listOlder("ohbox", cursor === undefined ? {} : { cursor });
    if (page.state !== "ready") throw new Error(page.state);
    list.push(...page.items);
    if (page.nextCursor === null) break;
    cursor = page.nextCursor;
  }
  expect([list.length, engine.storePageCacheRows()]).toEqual([200, 150]);
  return {
    engine, sent,
    /** What the store answers a page with from here on. */
    serve: (as: typeof told) => { told = as; },
    row: (id: string) => engine.storePageRow(list.find((m) => m.id === id)!),
    say: async (change: Partial<SyncChange>) => {
      feed.push([{ type: "message", seq: ++seq, updatedAt: NOW, ...change } as SyncChange]);
      await engine.syncOnce();
    },
  };
}

describe("an old letter drawn from the list's own copy", () => {
  it("is read by a verb, moves at the press, and the way back names where it stood", async () => {
    const w = await drawnFourPages();
    const move: EngineMutation = { kind: "move", messageId: "p1-7", folder: "Clients" };
    expect(w.engine.verbRead().get<EngineMessage>("message", "p1-7")?.folder).toBe("INBOX");
    expect(inverseMutations(w.engine.verbRead(), move)).toEqual([{ kind: "move", messageId: "p1-7", folder: "INBOX" }]);
    const pending = w.engine.mutate(move);
    expect(w.row("p1-7")?.folder, "painted in the press's own tick").toBe("Clients");
    expect((await pending).status).toBe("confirmed");
    expect(w.sent).toEqual([move]);
    expect(w.row("p1-7")?.folder).toBe("Clients");
  });

  it("stays where it was moved to once the server has said so, and takes what is said after that", async () => {
    const w = await drawnFourPages();
    const said = (over: Partial<EngineMessage>) =>
      w.say({ op: "update", id: "p1-7", entity: { ...letter("p1-7", "2025-11-10T09:00:00.000Z"), updatedAt: NOW, ...over } });
    await w.engine.mutate({ kind: "move", messageId: "p1-7", folder: "Clients" });
    await said({ folder: "Clients" });
    expect(w.row("p1-7")?.folder).toBe("Clients");
    await said({ folder: "INBOX", unread: false });
    expect([w.row("p1-7")?.folder, w.row("p1-7")?.unread]).toEqual(["INBOX", false]);
  });

  it("goes back to where the last page read found it, not to where an earlier one did", async () => {
    const w = await drawnFourPages();
    w.serve((m) => (m.id === "p1-7" ? { ...m, folder: "ohmail/Receipts" } : m));
    await w.engine.pageStore("all", { fresh: false });
    for (const month of ["2024-01", "2024-02", "2024-03"]) await w.engine.pageStore("all", { before: { date: `${month}-01T00:00:00.000Z`, id: "x" } });
    expect(inverseMutations(w.engine.verbRead(), { kind: "move", messageId: "p1-7", folder: "Clients" }))
      .toEqual([{ kind: "move", messageId: "p1-7", folder: "ohmail/Receipts" }]);
  });

  it("is not found any more once its mailbox was removed", async () => {
    const w = await drawnFourPages();
    await w.say({ type: "mailbox", op: "delete", id: "mb1" } as Partial<SyncChange>);
    expect(w.engine.verbRead().get("message", "p1-7")).toBeUndefined();
  });

  it("is marked read, and goes when it is deleted", async () => {
    const w = await drawnFourPages();
    await w.engine.mutate({ kind: "mark_seen", messageIds: ["p1-3"], unread: false });
    expect(w.row("p1-3")?.unread).toBe(false);
    await w.engine.mutate({ kind: "message_delete", messageId: "p1-4" });
    expect(w.row("p1-4")).toBeNull();
  });
});
