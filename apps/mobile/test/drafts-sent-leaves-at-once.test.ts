/**
 * A SENT LETTER LEAVES THE PHONE'S DRAFTS ON THE SEND'S ANSWER. The send route answers with the
 * delivered row and its version and no change, so the row reads `draft` in this mirror until a later
 * `/sync`. The web's Drafts already drops a row whose delivery the engine confirmed; the phone's list,
 * projected from the same engine, kept showing the sent letter in that gap.
 */
import type { EngineMutation } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import { MemoryMirrorStore, OhmailEngine, OUTBOX_TYPE, SqlMirrorStore, type EngineAdapter, type MirrorStore, type SyncChange } from "@ohmail/client-engine";
import { createProjector, type ProjectionInputs } from "../src/state/world-projection";
import { liveActions, SCREENING_UNSUPPLIED, type WorldActions } from "../src/state/live";
import { sqlWorld } from "./helpers/pair-server";

const NOW = new Date("2026-09-20T15:00:00.000Z");

const row = (id: string, seq: number): SyncChange => ({
  type: "draft", op: "create", id, seq, updatedAt: NOW.toISOString(),
  entity: {
    id, mailboxId: "mb-1", threadId: null, inReplyToMessageId: null, subject: `Letter ${id}`, body: "the body",
    to: [{ name: "Ada", address: "ada@fake.test" }], cc: [], bcc: [], rationale: null, status: "draft",
    createdAt: "2026-09-20T14:00:00.000Z", updatedAt: "2026-09-20T14:29:00.000Z",
  },
} as unknown as SyncChange);

const PARENT = {
  id: "m-1", accountId: "acct", mailboxId: "mb-1", threadId: "t-1", messageIdHeader: null, subject: "Invoice 12",
  from: { name: "Ada", address: "ada@fake.test" }, to: [{ name: null, address: "me@fake.test" }], cc: [],
  date: "2026-09-20T13:00:00.000Z", folder: "INBOX", snippet: "", unread: false, hasAttachments: false, attachmentCount: 0,
  sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
  triage: null, labels: [], remoteContent: "none", updatedAt: "2026-09-20T13:00:00.000Z", body: "The invoice.",
};
/** A reply to PARENT, kept in Drafts. */
const replyRow = (): SyncChange => {
  const c = row("r-1", 5) as unknown as { entity: Record<string, unknown> };
  Object.assign(c.entity, { inReplyToMessageId: "m-1", subject: "Re: Invoice 12", body: "Paid today.", contentRevision: "rev-r-1" });
  return c as unknown as SyncChange;
};

/** Two drafts and a reply on the first page; after it, `/sync` brings nothing new. The send answers as HTTP does. */
function engineOver(store: MirrorStore = new MemoryMirrorStore()): OhmailEngine {
  let first = true;
  const adapter = {
    sync: async () => {
      const creates = first ? [
        { type: "message", op: "create", id: "m-1", seq: 2, updatedAt: NOW.toISOString(), entity: PARENT } as unknown as SyncChange,
        row("d-1", 3), row("d-2", 4), replyRow(),
      ] : [];
      first = false;
      return { changes: { creates, updates: [], moves: [], deletes: [] }, cursor: "4", hasMore: false, serverTime: NOW.toISOString() };
    },
    fetchBody: async () => null,
    mutate: async (m: EngineMutation) => (m.kind === "mail_send"
      ? { changes: [], seq: 7, sentDraftId: m.draftId!, sentDraftThrough: 7, providerMessageId: "<sent@x>" }
      : { changes: [], seq: null }),
  } as unknown as EngineAdapter;
  return new OhmailEngine({ adapter, store, now: () => NOW });
}

/** The provider's inputs, as `world-clock.test.ts` drives the shipped projector. */
const inputs = (engine: OhmailEngine): ProjectionInputs => ({
  engine, worldKey: "rig", standalone: false, bearer: null, images: "direct" as never, zone: "UTC", locale: "en",
  now: NOW, foldersOn: false, foldersPending: false, foldersStorable: true, walker: null, searchWalker: null,
  openOffMirror: () => undefined, scopes: {}, leavingWaiting: [], heldDeletes: new Set(), heldPlaces: new Map() as never,
  ownAddresses: [], posture: SCREENING_UNSUPPLIED, actions: {} as WorldActions, onPresented: () => undefined,
  account: () => ({ name: "rig", email: "" }), setFoldersEnabled: async () => true, folderSummary: async () => null,
  rememberResurfaceTime: () => undefined, signatures: null, resurfaceTime: null, screenerServer: null, relayed: null, mailboxes: null,
  waitingSends: engine.waitingSends(),
} as unknown as ProjectionInputs);

const send = (draftId: string): EngineMutation => ({
  kind: "mail_send", draftId, inReplyTo: null, mailboxId: "mb-1", subject: `Letter ${draftId}`, body: "the body",
  to: [{ name: "Ada", address: "ada@fake.test" }], cc: [], bcc: [],
} as unknown as EngineMutation);

describe("the phone's Drafts after a send the server confirmed", () => {
  it("drops the sent row before sync says so, and keeps the other draft", async () => {
    const engine = engineOver();
    await engine.start();
    const projector = createProjector();
    expect(projector.project(inputs(engine)).drafts.map((d) => d.id).sort()).toEqual(["d-1", "d-2", "r-1"]);
    const res = await engine.mutate(send("d-1"));
    expect(res.status).toBe("confirmed");
    await engine.syncOnce();
    expect(engine.read().get<{ status: string }>("draft", "d-1")?.status, "sync has not told this mirror").toBe("draft");
    expect(projector.project(inputs(engine)).drafts.map((d) => d.id).sort()).toEqual(["d-2", "r-1"]);
  });

  it("a sent reply is not offered again as the kept reply to its message", async () => {
    const engine = engineOver();
    await engine.start();
    const actions = liveActions({ engine, toast: () => undefined, zone: "UTC" } as never);
    expect(actions.keptReply("m-1")).toMatchObject({ kind: "resume", draft: { id: "r-1" } });
    expect((await engine.mutate(send("r-1"))).status).toBe("confirmed");
    await engine.syncOnce();
    expect(engine.read().get<{ status: string }>("draft", "r-1")?.status, "sync has not told this mirror").toBe("draft");
    expect(actions.keptReply("m-1")).toEqual({ kind: "none" });
  });
});

it.each([0, 2])("a sent row stays hidden after reopening SQLite (%s refused receipt writes)", async (refuseReceiptWrites) => {
  const world = sqlWorld();
  const options = { owner: "send-restart", open: world.open };
  const store = new SqlMirrorStore(options);
  const commit = store.commitLocal.bind(store);
  let refused = 0;
  if (refuseReceiptWrites > 0) {
    store.commitLocal = async (puts, deletes) => {
      if (refused < refuseReceiptWrites && puts.some(({ type, entity }) => type === OUTBOX_TYPE
        && typeof entity === "object" && entity !== null && "draftDelivery" in entity)) {
        refused++;
        throw new Error("receipt write refused");
      }
      await commit(puts, deletes);
    };
  }
  const engine = engineOver(store);
  await engine.start();
  try {
    expect((await engine.mutate(send("d-1"))).status).toBe("confirmed");
    expect(refused).toBe(refuseReceiptWrites);
    await engine.syncOnce();
    expect(createProjector().project(inputs(engine)).drafts.map((d) => d.id)).not.toContain("d-1");
  } finally {
    store.close();
  }
  const reopened = new SqlMirrorStore(options);
  const mutate = vi.fn();
  const adapter = {
    mutate,
    sync: async () => ({
      changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "4", hasMore: false, serverTime: NOW.toISOString(),
    }),
  } as unknown as EngineAdapter;
  const restarted = new OhmailEngine({ adapter, store: reopened, now: () => NOW });
  await restarted.start();
  try {
    const projector = createProjector();
    expect(restarted.confirmedDraft("d-1")?.status, "the stored row is still stale").toBe("draft");
    expect(projector.project(inputs(restarted)).drafts.map((d) => d.id)).not.toContain("d-1");
    expect(mutate, "restarting does not replay a confirmed send").not.toHaveBeenCalled();
    await reopened.applyChanges([row("d-1", 8)]);
    expect(projector.project(inputs(restarted)).drafts.map((d) => d.id), "a later version is visible").toContain("d-1");
  } finally {
    reopened.close();
  }
});
