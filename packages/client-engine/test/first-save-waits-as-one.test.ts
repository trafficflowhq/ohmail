/**
 * ONE LETTER IS ONE DRAFT, WITH A CONNECTION OR WITHOUT. A letter's first save that waits for the
 * connection is replaced by the next one under its key, and never joined by it. The server below keeps
 * a create's key as the route does: the same words again answer with the same row, other words are
 * refused `idempotency_replay`, and the row a key made can be asked for.
 */
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import type { EngineDraft, EngineMutation } from "@ohmail/wire";
import {
  IndexedDbMirrorStore, MemoryMirrorStore, MutationRejectedError, OhmailEngine, OUTBOX_TYPE, type MirrorStore, type SyncChange,
} from "@ohmail/client-engine";
import { FAKE_NOW } from "./helpers/fake-store.js";

type Save = Extract<EngineMutation, { kind: "draft_save" }>;
const words = (body: string): Save => ({
  kind: "draft_save", draftId: null, mailboxId: "mb", subject: "Plans", body, to: [{ name: null, address: "mia@people.test" }], cc: [], bcc: [],
});

class Server {
  rows = new Map<string, EngineDraft & { contentRevision: string }>();
  made = new Map<string, { id: string; revision: string; body: string }>();
  log: SyncChange[] = [];
  line: "up" | "down" | "loses the answer" | "fails" = "up";
  private write(id: string, body: string, op: "create" | "update"): SyncChange {
    const seq = this.log.length + 1;
    const row = { id, mailboxId: "mb", subject: "Plans", body, to: [], cc: [], bcc: [], status: "draft", createdAt: "", updatedAt: "", contentRevision: `rev-${seq}` };
    this.rows.set(id, row as never);
    const change = { type: "draft", op, id, seq, updatedAt: FAKE_NOW.toISOString(), entity: row } as unknown as SyncChange;
    this.log.push(change);
    return change;
  }
  editElsewhere(id: string, body: string): void { this.write(id, body, "update"); }
  private take(m: Save, key: string) {
    const refuse = (code: string): never => { throw new MutationRejectedError(code, { status: 409, code, retryable: false }); };
    const answer = (c: SyncChange) => ({ changes: [c], seq: c.seq, entityId: c.id, revision: this.rows.get(c.id)!.contentRevision });
    if (m.draftId === null) {
      const before = this.made.get(key);
      if (before !== undefined && before.body !== m.body) refuse("idempotency_replay");
      if (before !== undefined) return { changes: [], seq: null, entityId: before.id, revision: before.revision };
      const c = this.write(`row-${this.made.size + 1}`, m.body, "create");
      this.made.set(key, { id: c.id, revision: this.rows.get(c.id)!.contentRevision, body: m.body });
      return answer(c);
    }
    const row = this.rows.get(m.draftId)!;
    if (m.ifContentRevision !== undefined && m.ifContentRevision !== row.contentRevision && row.body !== m.body) refuse("draft_changed");
    return answer(this.write(m.draftId, m.body, "update"));
  }
  engine(store: MirrorStore): OhmailEngine {
    const cut = (): never => { throw new MutationRejectedError("no signal", { code: "network", retryable: true }); };
    return new OhmailEngine({
      store, now: () => FAKE_NOW,
      adapter: {
        sync: async ({ since }: { since: string | null }) => {
          if (this.line === "down") cut();
          const from = Number(since ?? 0);
          return {
            changes: { creates: this.log.slice(from), updates: [], moves: [], deletes: [] },
            cursor: String(this.log.length), hasMore: false, serverTime: FAKE_NOW.toISOString(),
          };
        },
        mutate: async (m: EngineMutation, o: { idempotencyKey: string }) => {
          if (this.line === "down") cut();
          if (this.line === "fails") throw new MutationRejectedError("broken", { status: 500, code: null, retryable: true });
          const said = this.take(m as Save, o.idempotencyKey);
          return this.line === "loses the answer" ? cut() : said;
        },
        draftFromCreate: async (key: string) => {
          const row = this.made.get(key);
          return row === undefined ? null : { id: row.id, revision: row.revision };
        },
      },
    } as never);
  }
}

const drafts = (e: OhmailEngine): string[] => e.read().list<EngineDraft>("draft").map((d) => d.body ?? "");
const waiting = (e: OhmailEngine): string[] => e.pendingMutations().map((p) => (p.mutation as Save).body);

describe("a letter written on while its first save waits", () => {
  it("is one row on the screen, one save on the disk, and one draft after a restart", async () => {
    const server = new Server();
    const factory = new IDBFactory();
    const store = new IndexedDbMirrorStore({ factory, owner: "writing" });
    const engine = server.engine(store);
    await engine.start();
    server.line = "down";
    const ids = new Set<string>();
    for (const body of ["One.", "One. Two.", "One. Two. Three."]) {
      expect((await engine.mutate(words(body), { key: "letter" })).status).toBe("queued");
      expect(drafts(engine)).toEqual([body]);
      ids.add(engine.read().list<EngineDraft>("draft")[0]!.id);
    }
    expect(ids.size, "the row in Drafts was replaced by another one at every pause").toBe(1);
    expect(waiting(engine)).toEqual(["One. Two. Three."]);
    expect(store.entries(OUTBOX_TYPE)).toHaveLength(1);
    store.close();

    server.line = "up";
    const again = server.engine(new IndexedDbMirrorStore({ factory, owner: "writing" }));
    await again.start();
    await again.syncOnce();
    expect([...server.rows.values()].map((r) => r.body)).toEqual(["One. Two. Three."]);
    expect(drafts(again)).toEqual(["One. Two. Three."]);
  });

  it("writes to the row its first save made when only the answer was lost", async () => {
    const server = new Server();
    const engine = server.engine(new MemoryMirrorStore());
    await engine.start();
    server.line = "loses the answer";
    await engine.mutate(words("One."), { key: "letter" });
    server.line = "down";
    await engine.mutate(words("One. Two."), { key: "letter" });
    server.line = "up";
    await engine.flushPending();
    expect([...server.rows.values()].map((r) => r.body)).toEqual(["One. Two."]);
    expect(engine.createdDraftOf("letter")).toEqual({ id: "row-1", revision: server.rows.get("row-1")!.contentRevision });
    await engine.syncOnce();
    expect(drafts(engine)).toEqual(["One. Two."]);
    expect([waiting(engine), engine.abandoned()]).toEqual([[], []]);
  });

  /* The row a released version reads knows no ledger. While a Send waits it has to be the save that made the draft the
     Send names: under a key of its own that version would leave the newest text in Drafts beside the sent letter. */
  it("stands on the disk as the save its waiting Send names, and on its own again once that Send is taken back", async () => {
    const server = new Server();
    const factory = new IDBFactory();
    let store = new IndexedDbMirrorStore({ factory, owner: "carried" });
    let engine = server.engine(store);
    await engine.start();
    const onDisk = () => store.entries<{ key: string; withdrawn?: true; mutation: Save }>(OUTBOX_TYPE).map((e) => e.entity)
      .filter((e) => e.mutation.kind === "draft_save" && e.withdrawn !== true).map((e) => [e.key === "letter", e.mutation.body]);
    server.line = "loses the answer";
    await engine.mutate(words("One."), { key: "letter" });
    server.line = "down";
    await engine.mutate(words("One. Two."), { key: "letter" });
    expect(onDisk()).toEqual([[false, "One. Two."]]);
    await engine.mutate({
      kind: "mail_send", inReplyTo: null, mailboxId: "mb", subject: "Plans", body: "One. Two.", to: words("").to, draftCreateKey: "letter",
    } as EngineMutation, { key: "press" });
    expect(onDisk()).toEqual([[true, "One."]]);
    store.close();
    store = new IndexedDbMirrorStore({ factory, owner: "carried" });
    engine = server.engine(store);
    await engine.start().catch(() => undefined);
    expect(waiting(engine)[0], "this version lost the newest words").toBe("One. Two.");
    await engine.withdrawQueued("press");
    expect(onDisk()).toEqual([[false, "One. Two."]]);
    store.close();
  });

  it("tried again from the list of what was not saved, it writes to that row as well", async () => {
    const server = new Server();
    const factory = new IDBFactory();
    let store = new IndexedDbMirrorStore({ factory, owner: "given-up" });
    let engine = server.engine(store);
    await engine.start();
    server.line = "loses the answer";
    await engine.mutate(words("One."), { key: "letter" });
    server.line = "fails";
    await engine.mutate(words("One. Two."), { key: "letter" });
    for (let i = 0; i < 40 && engine.abandoned().length === 0; i++) await engine.flushPending();
    expect(engine.abandoned()).toMatchObject([{ key: "letter", mutation: { draftId: null, body: "One. Two." } }]);
    store.close();

    server.line = "up";
    store = new IndexedDbMirrorStore({ factory, owner: "given-up" });
    engine = server.engine(store);
    await engine.start();
    const [listed] = engine.abandoned();
    expect(listed).toMatchObject({ key: "letter", mutation: { draftId: null, body: "One. Two." }, retryable: true });
    expect((await engine.retryAbandoned(listed!.id)).status).toBe("confirmed");
    expect([...server.rows.values()].map((r) => r.body)).toEqual(["One. Two."]);
    store.close();
  });

  it("keeps both versions when that row was changed on another device meanwhile", async () => {
    const server = new Server();
    const engine = server.engine(new MemoryMirrorStore());
    await engine.start();
    server.line = "loses the answer";
    await engine.mutate(words("One."), { key: "letter" });
    server.line = "down";
    await engine.mutate(words("One. Two."), { key: "letter" });
    server.editElsewhere("row-1", "One. From the phone.");
    server.line = "up";
    await engine.flushPending();
    await engine.syncOnce();
    expect([...server.rows.values()].map((r) => r.body).sort()).toEqual(["One. From the phone.", "One. Two."]);
    expect(engine.keptAsNewDrafts()).toMatchObject([{ from: "row-1", row: "row-2" }]);
  });

  it("keeps the save that waits when the disk refuses the newer one", async () => {
    const server = new Server();
    const store = new MemoryMirrorStore();
    const engine = server.engine(store);
    await engine.start();
    server.line = "down";
    await engine.mutate(words("One."), { key: "letter" });
    const commit = store.commitLocal.bind(store);
    store.commitLocal = async () => { throw new Error("disk full"); };
    expect((await engine.mutate(words("One. Two."), { key: "letter" })).status).toBe("rolled_back");
    store.commitLocal = commit;
    expect([waiting(engine), drafts(engine)]).toEqual([["One."], ["One."]]);
  });

  it("CONTROL: two letters are two drafts", async () => {
    const server = new Server();
    const engine = server.engine(new MemoryMirrorStore());
    await engine.start();
    server.line = "down";
    await engine.mutate(words("To Mia."), { key: "letter" });
    await engine.mutate(words("To Tim."), { key: "other" });
    expect(drafts(engine).sort()).toEqual(["To Mia.", "To Tim."]);
    server.line = "up";
    await engine.flushPending();
    expect(server.rows.size).toBe(2);
  });
});
