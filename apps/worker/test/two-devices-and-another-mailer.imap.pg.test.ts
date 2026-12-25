import type { MessageStateDTO } from "@ohmail/wire";
import { UNMETERED_STORAGE_CAP } from "@trafficflow/core/mail";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { ImapFlow } from "../../../packages/core/test/adapters/_imapenv.js";
import {
  accounts, contacts, mailboxes, messageBodies, messageInstances, messageStates, messageTags, messages, type Tx,
} from "@trafficflow/db";
import { realPgAvailable, serviceUp } from "@trafficflow/db/testing";
import { runMigrations } from "@trafficflow/db/admin";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { ImapAdapter } from "@trafficflow/core/adapters/imap";
import type { ImapConfig } from "@trafficflow/core/adapters/imap-types";
import {
  MessageService, SyncService, TagsService, TriageService, dbFor, type Db as ServicesDb, type ServiceContext,
} from "@trafficflow/services";
import { MemoryMirrorStore, triagePiles } from "@ohmail/client-engine";
import { runSyncCycle } from "@ohmail/organizer/sync";
import { FIXTURE_DOOR, FIXTURE_LEASE } from "../../../packages/organizer/test/_door.js";
import { DB_URL, ORGANIZER_CONSENT, refuseDriftedSharedDb } from "../../../packages/organizer/test/_workerdb.js";

/** TWO DEVICES FILE A LETTER WHILE ANOTHER MAIL PROGRAM MOVES IT — an order DRAWN from a seed: a phone and a desktop (two API sessions,
 * each with its own mirror) tag, file, clear and pull while another IMAP connection moves and removes letters. */
const HOST = process.env.IMAP_CONDSTORE_HOST ?? process.env.IMAP_HOST ?? "127.0.0.1";
const PORT = Number(process.env.IMAP_CONDSTORE_PORT ?? 3144);
const PASS = process.env.IMAP_CONDSTORE_PASS ?? "testpass-password";
const up = serviceUp("dovecot", `${HOST}:${PORT}`);
const PG_UP = await realPgAvailable();
const owned = makeOwnedDb(DB_URL);
const db = owned.db as unknown as Tx;
beforeAll(async () => { if (PG_UP) { await refuseDriftedSharedDb(); await runMigrations(DB_URL); } }, 120_000);
const numbers = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const seedList = (): number[] => {
  if (process.env.STORY_SEEDS === undefined) return [4211];
  return process.env.STORY_SEEDS.split(",").flatMap((part) => {
    const [a, b] = part.trim().split("-").map(Number);
    return b === undefined || Number.isNaN(b) ? [a!] : Array.from({ length: b - a! + 1 }, (_, i) => a! + i);
  });
};
let stories = 0, externalMoves = 0, externalExpunges = 0;
afterAll(async () => {
  console.log(`two devices and another mailer: ${stories} stories, ${externalMoves} external moves, ${externalExpunges} expunges`);
  await owned.close();
});
const closers: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const c of closers.splice(0)) await c().catch(() => undefined); });
const LETTERS = ["cedar", "rowan", "alder", "hazel"] as const, UNTOUCHED = "hazel";
const TAG_NAMES = ["reading", "errands"] as const;
const eml = (to: string, header: string, subject: string, marker: string): string => [
  `Message-ID: <${header}>`, "From: neighbour@x.example", `To: ${to}`, `Subject: ${subject}`,
  "Date: Mon, 12 Oct 2026 01:19:58 +0000", "Content-Type: text/plain; charset=utf-8", "", marker,
].join("\r\n");
async function uidOf(c: ImapFlow, path: string, header: string): Promise<number> {
  const l = await c.getMailboxLock(path);
  try {
    const r = await c.search({ header: { "message-id": header } }, { uid: true });
    return Array.isArray(r) && r.length ? r[0]! : 0;
  } finally { l.release(); }
}
/** The server's folders, enumerated by Message-ID — the comparison's spine. */
async function foldersHolding(c: ImapFlow, header: string): Promise<string[]> {
  const out: string[] = [];
  for (const p of ["INBOX", "Projects", "Trash"]) if (await uidOf(c, p, header) > 0) out.push(p);
  return out;
}
type Letter = { name: string; header: string; id: string; marker: string; folder: string; pending: string | null;
  state: string | null; tags: Set<string>; gone: boolean; changedAt: number; reconciled: boolean };
type Act = { k: string; d?: string; l?: string; to?: string; t?: string; lose?: boolean };
type Model = { tick: number; expunges: number; letters: Letter[]; lastPull: Record<string, number> };
type Dev = { name: string; ctx: ServiceContext; mirror: MemoryMirrorStore; since: string | undefined; heard: string[];
  ask: <T>(what: string, fn: () => Promise<T>) => Promise<T> };
const place = (l: Letter): string => (l.folder === "INBOX" ? "Projects" : "INBOX");
/**
 * What is legal now, from what the server accepted and what each device was shown. A filing waits for the
 * cycle that reconciled the letter: a stale record writes a desire the record already matches.
 */
function oracle(m: Model): Act[] {
  const acts: Act[] = [{ k: "pull", d: "phone" }, { k: "pull", d: "desk" }, { k: "cycle" }];
  for (const l of m.letters) {
    if (l.name === UNTOUCHED || l.gone) continue;
    for (const d of ["phone", "desk"]) {
      if (m.lastPull[d] === undefined) continue;
      acts.push({ k: "later", d, l: l.name });
      if (m.lastPull[d] >= l.changedAt) {
        if (l.state === "reply_later") acts.push({ k: "clear", d, l: l.name });
        for (const t of TAG_NAMES) acts.push(l.tags.has(t) ? { k: "untag", d, l: l.name, t } : { k: "tag", d, l: l.name, t });
      }
      if (l.pending === null && l.reconciled && (l.folder === "INBOX" || l.folder === "Projects"))
        acts.push({ k: "file", d, l: l.name, to: place(l) }, { k: "file", d, l: l.name, to: place(l), lose: true });
    }
    if (l.pending === null && (l.folder === "INBOX" || l.folder === "Projects")) {
      acts.push({ k: "move", l: l.name, to: place(l) });
      if (m.expunges === 0) acts.push({ k: "expunge", l: l.name });
    }
  }
  return acts;
}
function apply(m: Model, a: Act): void {
  m.tick += 1;
  const l = a.l !== undefined ? m.letters.find((x) => x.name === a.l) : undefined;
  if (a.k === "later" && l) { l.state = "reply_later"; l.changedAt = m.tick; }
  else if (a.k === "clear" && l) { l.state = null; l.changedAt = m.tick; }
  else if (a.k === "tag" && l && a.t) { l.tags.add(a.t); l.changedAt = m.tick; }
  else if (a.k === "untag" && l && a.t) { l.tags.delete(a.t); l.changedAt = m.tick; }
  else if ((a.k === "file" || a.k === "delete") && l) l.pending = a.k === "delete" ? "Trash" : a.to!;
  else if (a.k === "cycle") {
    for (const x of m.letters) { if (x.pending !== null) { x.folder = x.pending; x.pending = null; } x.reconciled = true; }
  } else if (a.k === "move" && l) { l.folder = a.to!; l.reconciled = false; }
  else if (a.k === "expunge" && l) { l.folder = "gone"; l.gone = true; m.expunges += 1; }
  else if (a.k === "pull" && a.d) m.lastPull[a.d] = m.tick;
}
function holds(acts: Act[]): boolean {
  if (acts.length !== 12 || !acts.some((a) => a.k === "file" && a.lose === true)) return false;
  if (!acts.some((a) => a.k === "later") || new Set(acts.filter((a) => a.d !== undefined).map((a) => a.d)).size < 2) return false;
  const ext = acts.flatMap((a, i) => (a.k === "move" || a.k === "expunge" ? [i] : []));
  return ext.some((i) => acts.slice(0, i).some((x) => x.d !== undefined) && acts.slice(i + 1).some((x) => x.d !== undefined));
}
function draw(seed: number): Act[] {
  const rnd = numbers(seed);
  for (let attempt = 0; attempt < 60; attempt++) {
    const letters: Letter[] = LETTERS.map((name) => ({
      name, header: "", id: "", marker: "", folder: "INBOX", pending: null, state: null,
      tags: new Set<string>(), gone: false, changedAt: 0, reconciled: true,
    }));
    const m: Model = { tick: 0, expunges: 0, lastPull: { phone: 0, desk: 0 }, letters };
    const acts: Act[] = [];
    for (let i = 0; i < 12; i++) {
      const legal = oracle(m); const a = legal[Math.floor(rnd() * legal.length)]!;
      acts.push(a); apply(m, a);
    }
    if (holds(acts)) return acts;
  }
  throw new Error("the draw never satisfied the story's shape");
}
const CASES = {
  move: "a move outside ohmail keeps the tagged Later letter and its words",
  expunge: "a proved expunge leaves neither a visible letter nor a Later count",
  late: "a late filing and an unreadable Trash cannot destroy the surviving copy",
} as const; type CaseId = keyof typeof CASES;
describe.skipIf(!PG_UP || !up.up)(`two devices file a letter while another mail program moves it${up.why}`, () => {
  for (const caseId of Object.keys(CASES) as CaseId[]) for (const seed of seedList()) {
    it(`${CASES[caseId]}, seed ${seed}`, async () => {
      stories += 1; const trace: string[] = [];
      try { await theStory(seed, caseId, trace); } catch (error) {
        console.error(`seed ${seed}, case ${caseId}, the story failed after:\n${trace.map((s, i) => `${i + 1}. ${s}`).join("\n")}`);
        throw error;
      }
    }, 120_000);
  }
});
async function theStory(seed: number, caseId: CaseId, trace: string[]): Promise<void> {
  const stamp = randomUUID().slice(0, 8); const me = `t-${randomUUID()}@trafficflow.test`;
  const cfg: ImapConfig = { host: HOST, port: PORT, secure: false, auth: { user: me, pass: PASS } };
  const c = new ImapFlow({ host: cfg.host, port: cfg.port, secure: false, auth: cfg.auth, logger: false });
  await c.connect(); closers.push(() => c.logout());
  for (const p of ["Projects", "Trash"]) await c.mailboxCreate(p).catch(() => undefined);
  const [{ id: accountId }] = await db.insert(accounts).values({ name: `two-devices-${stamp}` }).returning();
  const [{ id: mailboxId }] = await db.insert(mailboxes)
    .values({ accountId, provider: "imap", address: me, ...ORGANIZER_CONSENT }).returning();
  await db.insert(contacts).values({ accountId, address: "neighbour@x.example" });
  const repo = makeDrizzleRepo(db); const adapter = new ImapAdapter(cfg);
  await adapter.connect(); closers.push(() => adapter.close());
  await adapter.ensureFolders(FIXTURE_DOOR);
  const headers = LETTERS.map((n) => `${n}-${stamp}@x.example`);
  const markers = LETTERS.map((n) => `the words of the ${n} letter and no others`);
  for (let i = 0; i < LETTERS.length; i++) await c.append("INBOX", eml(me, headers[i]!, `a letter of ${LETTERS[i]}`, markers[i]!));
  const deps = {
    repo, adapter, accountId, mailboxId, role: "organizer" as const, writeAuthority: FIXTURE_LEASE,
    storageCap: UNMETERED_STORAGE_CAP, trustedAuthservIds: new Set<string>(),
  };
  const drain = async (reality?: () => Promise<boolean>): Promise<void> => {
    for (let i = 1; i <= 8; i++) {
      const out = await runSyncCycle(deps);
      if (!out.hasBacklog && !out.owesFiling && (reality === undefined || await reality())) return;
    }
    throw new Error("the drain did not settle");
  };
  const rowOf = async (header: string) => (await db.select().from(messages)
    .where(and(eq(messages.mailboxId, mailboxId), eq(messages.messageIdHeader, header))))[0];
  const bodyText = async (id: string): Promise<string> =>
    (await db.select({ text: messageBodies.text }).from(messageBodies).where(eq(messageBodies.messageId, id)))[0]?.text ?? "";
  const stateOf = async (id: string): Promise<string | undefined> =>
    (await db.select({ state: messageStates.state }).from(messageStates).where(eq(messageStates.messageId, id)))[0]?.state;
  const tagsOf = async (id: string): Promise<string[]> =>
    (await db.select({ tagId: messageTags.tagId }).from(messageTags).where(eq(messageTags.messageId, id))).map((r) => r.tagId);
  const instancesOf = async (id: string): Promise<string[]> =>
    (await db.select({ folder: messageInstances.folder }).from(messageInstances).where(eq(messageInstances.messageId, id))).map((r) => r.folder);
  await drain(); const special = await adapter.findSpecialFolders();
  await repo.setMailboxSpecialFolders!(mailboxId, { junkFolder: null, trashFolder: special.trash ?? "Trash", sentFolder: null });
  const letters: Letter[] = await Promise.all(LETTERS.map(async (n, i) => ({
    name: n, header: headers[i]!, id: (await rowOf(headers[i]!))!.id, marker: markers[i]!,
    folder: "INBOX", pending: null, state: null, tags: new Set<string>(), gone: false, changedAt: 0, reconciled: true,
  })));
  const m: Model = { tick: 0, expunges: 0, lastPull: {}, letters };
  for (const l of m.letters) expect(await foldersHolding(c, l.header), `the precondition: ${l.name} is in INBOX`).toEqual(["INBOX"]);
  const triage = new TriageService(), svc = new MessageService(), tagSvc = new TagsService();
  const device = (name: string): Dev => {
    const ctx: ServiceContext = {
      db: dbFor(db as unknown as ServicesDb, accountId), accountId, userId: null,
      now: () => new Date(), requestId: `story-${name}`,
    };
    const mirror = new MemoryMirrorStore(); const heard: string[] = [];
    // The listener: what each device asked and what the server answered it, never a look-alike text.
    const ask = async <T>(what: string, fn: () => Promise<T>): Promise<T> => {
      try { const out = await fn(); heard.push(`${name} ${what}: answered`); return out; }
      catch (e) { heard.push(`${name} ${what}: ${e instanceof Error ? e.message : String(e)}`); throw e; }
    };
    return { name, ctx, mirror, since: undefined, heard, ask };
  };
  // The hook a device nobody touched follows: SyncService.getChanges into the mirror's applyResponse.
  const pull = async (d: Dev): Promise<void> => {
    for (;;) {
      const resp = await new SyncService().getChanges(d.ctx, d.since === undefined ? {} : { since: d.since });
      await d.mirror.applyResponse(resp); d.since = resp.cursor;
      if (!resp.hasMore) return;
    }
  };
  const phone = device("phone"), desk = device("desk");
  await phone.mirror.load(); await desk.mirror.load();
  const tagIds = new Map<string, string>();
  for (const t of TAG_NAMES) tagIds.set(t, (await tagSvc.create(phone.ctx, { name: t })).dto.id);
  await pull(phone); await pull(desk);
  m.lastPull = { phone: m.tick, desk: m.tick };
  /** One worker cycle until the world agrees, then the model synced: the walk adopts what another did. */
  const worldCycle = async (): Promise<void> => {
    // The server's "done" is what its record believes; drain until reality agrees — the folders, the
    // tombstones, the copies. A DEFERRED filing is not lost: the letter waits where the server holds it.
    await drain(async () => {
      for (const l of m.letters) {
        const rw = await rowOf(l.header);
        if (l.gone) { if (rw!.deletedAt === null) return false; continue; }
        const holding = (await foldersHolding(c, l.header)).sort();
        if (rw!.deletedAt !== null) { if (!holding.includes("Trash")) return false; continue; }
        const inst = (await instancesOf(l.id)).sort();
        if (holding.length === 0 || inst.join(",") !== holding.join(",")) return false;
      }
      return true;
    });
    for (const l of m.letters) {
      l.reconciled = true; const holding = await foldersHolding(c, l.header);
      if (l.gone) { expect(holding, `${l.name} is gone from every folder`).toEqual([]); continue; }
      if (l.pending !== null && holding.includes(l.pending)) l.folder = l.pending;
      l.pending = null;
      expect(holding, `the walk left ${l.name} where the story put it`).toContain(l.folder);
    }
  };
  const externalAct = async (l: Letter, kind: "move" | "expunge", to?: string): Promise<void> => {
    const uid = await uidOf(c, l.folder, l.header);
    expect(uid, `${l.name} is in ${l.folder} before the ${kind}`).toBeGreaterThan(0);
    const lk = await c.getMailboxLock(l.folder);
    try {
      if (kind === "move") { await c.messageMove([uid], to!, { uid: true }); externalMoves += 1; }
      else { await c.messageDelete([uid], { uid: true }); externalExpunges += 1; }
    } finally { lk.release(); }
    if (kind === "move") expect(await uidOf(c, to!, l.header), "the move landed").toBeGreaterThan(0);
  };
  const labelOf = (a: Act): string => {
    const d = a.d === undefined ? "" : `${a.d} `;
    const say: Record<string, string> = {
      later: `${d}put ${a.l} in Later`, clear: `${d}took ${a.l} out of Later`,
      tag: `${d}tagged ${a.l} with ${a.t}`, untag: `${d}took the tag ${a.t} off ${a.l}`,
      file: `${d}filed ${a.l} in ${a.to}${a.lose === true ? " and never heard the answer" : ""}`,
      delete: `${d}threw ${a.l} away`, pull: `${d}pulled`, cycle: "the worker ran a cycle",
      move: `another mail program moved ${a.l} to ${a.to}`, expunge: `another mail program removed ${a.l}`,
    };
    return say[a.k] ?? a.k;
  };
  const run = async (a: Act): Promise<void> => {
    const l = a.l !== undefined ? m.letters.find((x) => x.name === a.l)! : undefined;
    const d = a.d === undefined ? undefined : a.d === "phone" ? phone : desk;
    if (a.k === "later" || a.k === "clear") {
      const want = a.k === "later" ? "reply_later" : "none";
      const r = await d!.ask(labelOf(a), () => triage.setState(d!.ctx, l!.id, { state: want }));
      expect(r.state, "the server answered with the state it accepted").toBe(want);
    } else if (a.k === "tag" || a.k === "untag") {
      const id = tagIds.get(a.t!)!;
      const r = await d!.ask(labelOf(a), () => tagSvc.assign(d!.ctx, l!.id, id, a.k === "tag"));
      expect(r.labels.includes(id), "the answer carries the label list after the write").toBe(a.k === "tag");
    } else if (a.k === "file" || a.k === "delete") {
      // A lost answer: the server committed and answered (the listener noted it); the device never hears.
      await d!.ask(labelOf(a), () => (a.k === "file" ? svc.move(d!.ctx, l!.id, { folder: a.to! }) : svc.delete(d!.ctx, l!.id)));
    } else if (a.k === "pull") await pull(d!);
    else if (a.k === "cycle") await worldCycle();
    else if (a.k === "move") await externalAct(l!, "move", a.to!);
    else if (a.k === "expunge") await externalAct(l!, "expunge");
    else throw new Error(`the story drew an action nobody knows: ${a.k}`);
    apply(m, a); trace.push(labelOf(a));
  };
  const survivor = (taken: string[] = []): Letter => m.letters
    .find((l) => l.name !== UNTOUCHED && !l.gone && l.pending === null && !taken.includes(l.name))!;
  const settleAndPull = async (): Promise<void> => {
    await run({ k: "cycle" }); await run({ k: "pull", d: "phone" }); await run({ k: "pull", d: "desk" });
  };
  const acts = draw(seed); for (const a of acts) await run(a);
  await run({ k: "cycle" }); // Settle: a letter still in flight is not a survivor yet.
  const afterLater = new Set<string>(), laterAt = new Map<string, number>();
  for (const [i, a] of acts.entries()) {
    if (a.k === "later" && a.l !== undefined) laterAt.set(a.l, i);
    else if ((a.k === "move" || a.k === "expunge") && a.l !== undefined && (laterAt.get(a.l) ?? Infinity) < i) afterLater.add(a.l);
  }
  const pileOf = (d: Dev): string[] => triagePiles(d.mirror).replyLater.map((e) => e.messageId!);
  const claimsOf = (d: Dev): string[] => d.mirror.list<MessageStateDTO>("message_state").map((x) => x.messageId);
  if (caseId === "move") {
    let s = m.letters.find((l) => !l.gone && l.state === "reply_later" && afterLater.has(l.name));
    if (s === undefined) {
      s = survivor(); await run({ k: "tag", d: "desk", l: s.name, t: TAG_NAMES[0] });
      await run({ k: "later", d: "phone", l: s.name }); await run({ k: "move", l: s.name, to: place(s) });
    }
    await settleAndPull();
    const pileList = (await triage.listByState(phone.ctx, "reply_later")).items.map((x) => x.id);
    expect(pileList, "the server's Later still holds the moved letter").toContain(s.id);
    for (const d of [phone, desk]) expect(pileOf(d), `${d.name} keeps it in Later`).toContain(s.id);
    expect(await bodyText(s.id), "the moved letter kept its words").toContain(s.marker);
  } else if (caseId === "expunge") {
    let s = m.letters.find((l) => l.gone && afterLater.has(l.name));
    if (s === undefined) {
      s = survivor(); await run({ k: "later", d: "phone", l: s.name });
      await run({ k: "pull", d: "desk" });
      await run({ k: "expunge", l: s.name });
    }
    await settleAndPull();
  } else {
    const s = survivor(), t = survivor([s.name]);
    const to = place(s); await run({ k: "file", d: "phone", l: s.name, to, lose: true });
    await run({ k: "delete", d: "desk", l: t.name }); await run({ k: "cycle" });
    const parked = await rowOf(t.header); expect(parked, "the thrown letter keeps its row").toBeDefined();
    // An unreadable Trash: one cycle whose Trash read goes unanswered drops nothing.
    let deafReads = 0;
    const deaf = new Proxy(adapter, { get(target, prop) {
      if (prop === "uidsHeld") return async () => { deafReads += 1; return { k: "unanswered" as const }; };
      const v = Reflect.get(target, prop, target) as unknown;
      return typeof v === "function" ? (v as (...x: unknown[]) => unknown).bind(target) : v;
    } });
    await runSyncCycle({ ...deps, adapter: deaf });
    trace.push("a cycle ran with an unreadable Trash");
    expect(deafReads, "the Trash check really asked and went unanswered").toBeGreaterThan(0);
    expect(await uidOf(c, "Trash", t.header), "the unreadable Trash dropped the parked letter").toBeGreaterThan(0);
    expect((await rowOf(t.header))!.id, "the unreadable Trash left the row alone").toBe(parked!.id);
    expect(await bodyText(t.id), "nor did the unreadable Trash empty the body").toContain(t.marker);
    await settleAndPull();
    const fs = await repo.getFolderState(s.id);
    expect(fs?.desiredFolder, "the filing outlived the answer the device never heard").toBe(to);
  }
  // The final comparison: what the server holds by Message-ID, what Postgres says, what each device shows.
  const pileList = (await triage.listByState(phone.ctx, "reply_later")).items.map((x) => x.id);
  for (const d of [phone, desk]) {
    expect(d.heard.length > 0, `${d.name} asked something`).toBe(true);
    expect(d.heard.every((h) => h.endsWith("answered")), `every request ${d.name} made was answered`).toBe(true);
  }
  let alive = 0, copies = 0, goneCount = 0, deletedCount = 0;
  for (const l of m.letters) {
    const holding = (await foldersHolding(c, l.header)).sort();
    const row = await rowOf(l.header); expect(row, "every letter has its row").toBeDefined();
    const state = await stateOf(l.id); const body = await bodyText(l.id);
    if (l.gone || row!.deletedAt !== null) {
      if (l.gone) { goneCount += 1; expect(holding, "the removed letter is in no folder").toEqual([]); }
      else {
        deletedCount += 1; expect(holding, "the deleted letter is parked in Trash").toContain("Trash");
        expect(body, `the words of ${l.name} were not emptied`).toContain(l.marker);
      }
      expect(pileList, "a letter that left is in no pile").not.toContain(l.id);
      for (const d of [phone, desk]) {
        expect(pileOf(d), `${d.name} shows no letter that left`).not.toContain(l.id);
        if (l.gone) expect(claimsOf(d), `${d.name}'s claim left with its letter`).not.toContain(l.id);
        expect(d.mirror.get("message", l.id), `no visible letter on ${d.name}`).toBeUndefined();
      }
      if (l.gone && l.state === "reply_later") expect(state, "the state row is kept so a return finds its pile").toBe("reply_later");
      continue;
    }
    alive += 1;
    const pgTags = (await tagsOf(l.id)).sort(); const instances = (await instancesOf(l.id)).sort();
    copies += instances.length; expect(holding).toContain(l.folder);
    expect(instances, "the provider copies follow the server").toEqual(holding);
    expect(body, `the words of ${l.name} survived`).toContain(l.marker);
    if (l.name === UNTOUCHED) {
      expect(holding, "nobody moved the untouched letter").toEqual(["INBOX"]);
      expect(state, "the untouched letter has no state row").toBeUndefined(); expect(pgTags).toEqual([]);
    }
    const inPile = pileList.includes(l.id); const fs = await repo.getFolderState(l.id);
    for (const d of [phone, desk]) {
      const msg = d.mirror.get("message", l.id);
      expect(msg, `${l.name} is visible on ${d.name}`).toBeDefined();
      expect([...(msg?.labels ?? [])].sort(), `the tags of ${l.name} on ${d.name}`).toEqual(pgTags);
      expect(msg!.folder, `the place ${d.name} shows for ${l.name}`).toBe(fs?.desiredFolder ?? holding[0]);
      expect(pileOf(d).includes(l.id), `the Later pile of ${d.name} follows the server`).toBe(inPile);
      if (inPile) expect(claimsOf(d)).toContain(l.id);
    }
  }
  expect(copies, "logical letters are counted apart from their provider copies").toBe(alive);
  expect(alive + goneCount + deletedCount, "every letter is accounted for once").toBe(LETTERS.length);
}