/**
 * TWO QUICK ACTS ON ONE LETTER. A letter was tagged and moved before the tag was confirmed. The move's confirm took its
 * own copy of the row away, the older copy the tag had drawn stood again, and the letter came back to the Ohbox for as
 * long as three further syncs took. Once the mirror shows the later act, the earlier confirmed one is in it too and ends.
 */
import type { EngineMessage, EngineMutation } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import {
  MutationRejectedError,
  OhmailEngine,
  decodeSeqCursor,
  encodeSeqCursor,
  type EngineAdapter,
  type SyncChange,
  type SyncResponse,
} from "@ohmail/client-engine";

const NOW = new Date(Date.UTC(2026, 11, 29, 9));
const letter = (): EngineMessage =>
  ({
    id: "m", accountId: "account", mailboxId: "box", threadId: null, messageIdHeader: null, subject: "Museum itinerary",
    from: { name: null, address: "mila@example.test" }, to: [], cc: [], date: NOW.toISOString(), folder: "INBOX",
    snippet: "", unread: true, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: NOW.toISOString(),
  }) as EngineMessage;

/** A server whose answers wait until they are let go; `lags` holds its sync back at what it showed before. */
class Door implements EngineAdapter {
  row = letter();
  log: SyncChange[] = [];
  gates = new Map<string, () => void>();
  held = new Set<string>();
  refused = new Set<string>();
  /** Answered with the row itself; the others are confirmed by the next sync. */
  echoed = new Set<string>();
  /** The first long read of the mailbox is still under way: no sync ends. */
  reading: Promise<void> | null = null;
  offline = new Set<string>();
  shown: number | null = null;
  constructor() { this.write({}); }
  write(change: Partial<EngineMessage>): void {
    this.row = { ...this.row, ...change };
    const seq = this.log.length + 1;
    this.log.push({ type: "message", id: "m", seq, updatedAt: NOW.toISOString(), op: seq === 1 ? "create" : "update", entity: this.row } as SyncChange);
  }
  drop(): void {
    this.log.push({ type: "message", id: "m", seq: this.log.length + 1, updatedAt: NOW.toISOString(), op: "delete" } as SyncChange);
  }
  async sync({ since }: { since: string }): Promise<SyncResponse> {
    if (this.reading) await this.reading;
    const from = decodeSeqCursor(since) ?? 0;
    const rows = this.log.filter((c) => c.seq > from && c.seq <= (this.shown ?? this.log.length));
    return {
      changes: { creates: rows.filter((c) => c.op === "create"), updates: rows.filter((c) => c.op === "update"), moves: [], deletes: rows.filter((c) => c.op === "delete") },
      cursor: encodeSeqCursor(rows.at(-1)?.seq ?? from), hasMore: false, serverTime: NOW.toISOString(),
    };
  }
  async mutate(m: EngineMutation): Promise<{ changes: SyncChange[]; seq: number | null }> {
    if (this.offline.has(m.kind)) throw new MutationRejectedError("offline", { retryable: true });
    if (this.refused.has(m.kind)) throw Object.assign(new Error("refused"), { status: 409, code: "conflict" });
    if (m.kind === "tag_assign") this.write({ labels: [...this.row.labels.filter((t) => t !== m.tagId), ...(m.assigned ? [m.tagId] : [])] });
    if (m.kind === "move") this.write({ folder: m.folder as EngineMessage["folder"] });
    if (m.kind === "mark_seen") this.write({ unread: m.unread });
    if (this.held.has(m.kind)) await new Promise<void>((go) => this.gates.set(m.kind, go));
    return this.echoed.has(m.kind) ? { changes: [this.log.at(-1)!], seq: this.log.length } : { changes: [], seq: null };
  }
  async withdrawSend() { return { outcome: "unsupported" as const }; }
  async fetchBody(): Promise<null> { return null; }
}

const tag: EngineMutation = { kind: "tag_assign", messageId: "m", tagId: "project", assigned: true };
const move: EngineMutation = { kind: "move", messageId: "m", folder: "ohmail/News" };
const seen: EngineMutation = { kind: "mark_seen", messageIds: ["m"], unread: false };
const at = (e: OhmailEngine) => {
  const m = e.read().get<EngineMessage>("message", "m")!;
  return [m.folder, m.labels.join(), m.unread];
};
const settle = () => new Promise((go) => setTimeout(go, 20));
async function world() {
  const door = new Door();
  const engine = new OhmailEngine({ adapter: door, now: () => NOW });
  await engine.start();
  return { door, engine };
}

it.each([
  ["the tag is confirmed first", ["tag_assign", "move"]],
  ["the move is confirmed first", ["move", "tag_assign"]],
])("tagged and moved at once: %s, and the letter stays in its folder", async (_, order) => {
  const { door, engine } = await world();
  door.held = new Set(["tag_assign", "move"]);
  const acts = [engine.mutate(tag)];
  await settle();
  acts.push(engine.mutate(move));
  await settle();
  expect(at(engine)).toEqual(["ohmail/News", "project", true]);
  for (const kind of [...order, ...order]) {
    door.gates.get(kind)?.();
    door.gates.delete(kind);
    await settle();
    expect(at(engine)).toEqual(["ohmail/News", "project", true]);
  }
  await Promise.all(acts);
  expect(at(engine)).toEqual(["ohmail/News", "project", true]);
});

it("three at once, read, tagged and moved: every one of them stays", async () => {
  const { door, engine } = await world();
  door.held = new Set(["mark_seen", "tag_assign", "move"]);
  const acts = [seen, tag, move].map((m) => engine.mutate(m));
  for (let i = 0; i < 6; i++) {
    await settle();
    for (const [kind, go] of [...door.gates]) { door.gates.delete(kind); go(); }
  }
  await Promise.all(acts);
  expect(at(engine)).toEqual(["ohmail/News", "project", false]);
});

it("a copy that lags keeps the later act on screen, with the earlier one in it", async () => {
  const { door, engine } = await world();
  door.shown = 1;
  door.held = new Set(["tag_assign"]);
  const first = engine.mutate(tag);
  await settle();
  const second = engine.mutate(move);
  await settle();
  door.gates.get("tag_assign")?.();
  await Promise.all([first, second]);
  expect(at(engine)).toEqual(["ohmail/News", "project", true]);
  door.shown = null;
  await engine.syncOnce();
  expect(at(engine)).toEqual(["ohmail/News", "project", true]);
});

it("the later act refused: the letter is where the server has it, with its tag", async () => {
  const { door, engine } = await world();
  door.held = new Set(["tag_assign"]);
  door.refused.add("move");
  const first = engine.mutate(tag);
  await settle();
  const second = engine.mutate(move);
  await settle();
  door.gates.get("tag_assign")?.();
  await Promise.all([first, second]);
  await engine.syncOnce();
  expect(at(engine)).toEqual(["INBOX", "project", true]);
});

it("the move refused while the copy lags: the confirmed tag stays on the letter", async () => {
  const { door, engine } = await world();
  door.shown = 1;
  door.held = new Set(["tag_assign"]);
  door.refused.add("move");
  const first = engine.mutate(tag);
  await settle();
  const second = engine.mutate(move);
  await settle();
  door.gates.get("tag_assign")?.();
  await Promise.all([first, second]);
  expect(at(engine)).toEqual(["INBOX", "project", true]);
});

it("a move pressed on a tagged letter whose copy lags keeps the tag shown", async () => {
  const { door, engine } = await world();
  door.shown = 1;
  await engine.mutate(tag);
  door.held = new Set(["move"]);
  const second = engine.mutate(move);
  await settle();
  expect(at(engine)).toEqual(["ohmail/News", "project", true]);
  door.gates.get("move")?.();
  await second;
  expect(at(engine)).toEqual(["ohmail/News", "project", true]);
});

it("two tags at once, the second confirmed first: both are shown throughout", async () => {
  const { door, engine } = await world();
  const other: EngineMutation = { ...tag, tagId: "travel" };
  door.held = new Set(["tag_assign"]);
  const acts = [engine.mutate(tag), engine.mutate(other)];
  await settle();
  const tags = () => [...engine.read().get<EngineMessage>("message", "m")!.labels].sort();
  expect(tags()).toEqual(["project", "travel"]);
  for (let i = 0; i < 4; i++) {
    door.gates.get("tag_assign")?.();
    await settle();
    expect(tags()).toEqual(["project", "travel"]);
  }
  await Promise.all(acts);
});

it("moved, and moved back before the first answer: the letter ends where the last press put it", async () => {
  const { door, engine } = await world();
  door.held = new Set(["move"]);
  const acts = [engine.mutate(move)];
  await settle();
  acts.push(engine.mutate({ ...move, folder: "INBOX" } as EngineMutation));
  for (let i = 0; i < 4; i++) {
    await settle();
    expect(at(engine)[0]).toBe("INBOX");
    door.gates.get("move")?.();
    door.gates.delete("move");
  }
  await Promise.all(acts);
  expect(at(engine)[0]).toBe("INBOX");
});

describe("two acts while the line is down", () => {
  const away = async () => {
    const w = await world();
    w.door.offline = new Set(["tag_assign", "move", "mark_seen", "triage_set"]);
    return w;
  };

  it("two letters read, one of them marked unread again: the other stays read", async () => {
    const { door, engine } = await world();
    door.log.push({ type: "message", id: "n", seq: 2, updatedAt: NOW.toISOString(), op: "create", entity: { ...letter(), id: "n" } } as SyncChange);
    await engine.syncOnce();
    door.offline.add("mark_seen");
    await engine.mutate({ kind: "mark_seen", messageIds: ["m", "n"], unread: false });
    await engine.mutate({ kind: "mark_seen", messageIds: ["m"], unread: true });
    const unread = (id: string) => engine.read().get<EngineMessage>("message", id)!.unread;
    expect([unread("m"), unread("n")]).toEqual([true, false]);
  });

  it("a letter that came back is moved twice: it is not called back again", async () => {
    const { door, engine } = await world();
    const back = { messageId: "m", state: "resurfaced", bubbleUpAt: null, setAt: NOW.toISOString(), updatedAt: NOW.toISOString() };
    door.write({ triage: back as EngineMessage["triage"] });
    await engine.syncOnce();
    door.offline.add("move");
    await engine.mutate(move);
    await engine.mutate({ ...move, folder: "ohmail/Receipts" } as EngineMutation);
    const m = engine.read().get<EngineMessage>("message", "m")!;
    expect([m.folder, m.triage?.state ?? "none", m.placeDecided]).toEqual(["ohmail/Receipts", "none", true]);
  });

  it("tagged, put off and moved: the row says all three, and is one object between two reads", async () => {
    const { door, engine } = await away();
    const kept = { messageId: "m", state: "set_aside", bubbleUpAt: null, setAt: NOW.toISOString(), updatedAt: NOW.toISOString() };
    door.log.push({ type: "message_state", id: "kept", seq: 2, updatedAt: NOW.toISOString(), op: "create", entity: kept } as SyncChange);
    await engine.syncOnce();
    await engine.mutate(tag);
    const one = engine.read().get<EngineMessage>("message", "m")!;
    expect([one.labels, one.triage?.state]).toEqual([["project"], "set_aside"]);
    expect(engine.read().get("message", "m")).toBe(one);
    expect(engine.storePageRow(letter())?.triage?.state).toBe("set_aside");
    await engine.mutate(move);
    expect(at(engine).slice(0, 2)).toEqual(["ohmail/News", "project"]);
  });

  const state = (word: string) =>
    ({ messageId: "m", state: word, bubbleUpAt: null, setAt: NOW.toISOString(), updatedAt: NOW.toISOString() }) as EngineMessage["triage"];

});


it("read, tagged and moved while the mailbox is still being read: the letter leaves and stays away", async () => {
  const { door, engine } = await world();
  const gate = Promise.withResolvers<void>();
  door.reading = gate.promise;
  door.echoed.add("move");
  const running = engine.syncOnce().catch(() => undefined);
  const acts = [tag, seen, move].map((m) => engine.mutate(m));
  await settle();
  await settle();
  expect(at(engine)).toEqual(["ohmail/News", "project", false]);
  door.reading = null;
  gate.resolve();
  await Promise.all([running, ...acts]);
  for (let i = 0; i < 5; i++) {
    expect(at(engine), `after ${i} more syncs`).toEqual(["ohmail/News", "project", false]);
    await engine.syncOnce();
  }
});

it("a tag's colour changed twice while its copy lags: the last colour stays", async () => {
  const { door, engine } = await world();
  const row = { id: "project", name: "Project", hue: "moss", createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() };
  const put = (hue: string, op: string) =>
    door.log.push({ type: "tag", id: "project", seq: door.log.length + 1, updatedAt: NOW.toISOString(), op, entity: { ...row, hue } } as SyncChange);
  put("moss", "create");
  await engine.syncOnce();
  const answer = door.mutate.bind(door);
  door.mutate = async (m) => {
    if (m.kind === "tag_recolor") put(m.hue, "update");
    return answer(m);
  };
  door.shown = door.log.length;
  await engine.mutate({ kind: "tag_recolor", tagId: "project", hue: "ochre" } as EngineMutation);
  await engine.mutate({ kind: "tag_recolor", tagId: "project", hue: "denim" } as EngineMutation);
  door.shown = null;
  for (let i = 0; i < 4; i++) {
    expect(engine.read().get<{ hue: string }>("tag", "project")!.hue).toBe("denim");
    await engine.syncOnce();
  }
});

it("the first act's answer was lost while the mailbox is read: what came after it stays shown", async () => {
  const { door, engine } = await world();
  const gate = Promise.withResolvers<void>();
  door.reading = gate.promise;
  door.echoed.add("move");
  const running = engine.syncOnce().catch(() => undefined);
  door.offline.add("tag_assign");
  const acts = [tag, seen, { ...move, folder: "ohmail/Receipts" } as EngineMutation].map((m) => engine.mutate(m));
  await settle();
  await settle();
  expect(engine.read().get<EngineMessage>("message", "m")!.unread).toBe(false);
  door.offline.clear();
  door.reading = null;
  gate.resolve();
  await Promise.all([running, ...acts]);
});
