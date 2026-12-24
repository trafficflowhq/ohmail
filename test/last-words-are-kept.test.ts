import { randomUUID } from "node:crypto";
import type { EngineDraft, EngineMutation } from "@ohmail/wire";
import { IDBFactory } from "fake-indexeddb";
import { beforeAll, describe, expect, it } from "vitest";
import { drafts } from "@trafficflow/db";
import { apiRoutes, createApp, type ApiDeps } from "@trafficflow/api";
import { HttpAdapter, IndexedDbMirrorStore, OhmailEngine, OUTBOX_TYPE, type FetchLike } from "@ohmail/client-engine";
import { FIXED_NOW, makeDeps, seedMailbox, seedMessage, seedSession } from "../packages/api/test/helpers.js";

/**
 * THE LAST WORDS A PERSON TYPED ARE IN A DRAFT OR WERE SENT, AND A LETTER IS ONE DRAFT unless they were told
 * of a conflict. Checked as a rule and not case by case: a letter is written while the line loses requests
 * and answers, words are taken back to an earlier text, a file is added and removed, the app ends and starts,
 * and a second device edits, sends or discards the same draft. The engine, its adapter and the drafts routes
 * are the real ones; the order is drawn from a fixed seed, and a failure names its seed and its steps. `RUNS` asks
 * for more orders than the few a push takes (500 take five minutes), `FROM` for others.
 *
 * NOTHING WRITTEN IS LOST, AND A SECOND DRAFT IS THE PRICE: what the phone wrote stands on its own draft whatever
 * this device does, and one more draft of a letter is allowed for each conflict told and for each draft whose
 * save was never answered before the server forgot its key, by that draft's id.
 */
const app = createApp(apiRoutes);
type Save = Extract<EngineMutation, { kind: "draft_save" }>;
type Step =
  | "type" | "take back" | "a file more" | "no file" | "offline" | "online" | "lose a request" | "lose an answer" | "lose a saved answer" | "a day passes"
  | "flush" | "sync" | "restart" | "the phone edits" | "the phone sends" | "the phone discards"
  | "the phone types what stood here" | "the phone saves in between" | "the phone writes the same in a draft of its own"
  | "a file of the forward out" | "every file of the forward out" | "every file of the forward in" | "send it" | "throw it away"
  | "add a last word and send it" | "lose the Send's answer";

/** Numbers from a seed (mulberry). */
const numbers = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

let shared: Awaited<ReturnType<typeof makeDeps>>;
const delivered: string[] = [];
beforeAll(async () => {
  shared = await makeDeps(FIXED_NOW, {}, {
    sendAdapter: (async () => ({
      async send(m: { text?: string; messageId?: string }) { delivered.push(m.text ?? ""); return { providerMessageId: m.messageId ?? randomUUID() }; },
      async messageInSent() { return false; },
      async close() { /* nothing is open */ },
    })) as never,
  });
}, 90_000);

const PART_ONE = "11111111-1111-4111-8111-111111111111";
const PART_TWO = "22222222-2222-4222-8222-222222222222";
/** One letter, written by a person at one device while a phone has it too; `forward`: with the files of another. */
async function letter(steps: readonly Step[], o: { forward?: boolean; formatted?: boolean; desktop?: boolean; carried?: boolean; releasedVersionAfter?: boolean } = {}) {
  const { db, deps, clock } = shared;
  delivered.length = 0;
  const s = await seedSession(db, { now: clock.now(), accessExpiresAt: new Date(clock.now().getTime() + 90 * 86_400_000) });
  const mailboxId = await seedMailbox(db, { accountId: s.accountId, folders: ["INBOX"].map((folder) => ({ folder })) });
  const ask = (url: string, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${s.token}`);
    return app.handle(new Request(url, { ...init, headers }), { ...(deps as ApiDeps), session: null, idempotency: null });
  };
  const original = o.forward ? (await seedMessage(db, { accountId: s.accountId, mailboxId, folder: "INBOX", subject: "The files" })).id : null;
  let offline = false;
  const losses: Array<"request" | "answer"> = [];
  /** The answer to the next request to send is lost. */
  let sendUnanswered = false;
  /** How many answers of saves that changed the account are still to be lost: a replay or a refusal is heard. */
  let saved = 0;
  const holds = async (): Promise<string> => JSON.stringify((await db.select().from(drafts)).filter((d) => d.accountId === s.accountId).map((d) => [d.id, d.body, d.attachmentNames, d.forwardParts]));
  /** Words the person had already replaced, put on the account by this device afterwards. */
  const late: string[] = [];
  /** The versions this device's own saves left, answered or not. */
  const own = new Set<string>();
  /** Saves that arrived and were never answered, by draft; a day later no receipt can tell this device of them. */
  const unheard = new Set<string>();
  const forgotten = new Set<string>();
  const line: FetchLike = async (url, init) => {
    if (offline) throw new TypeError("fetch failed");
    const loss = (init?.method ?? "GET") === "GET" ? undefined : losses.shift();
    if (loss === "request") throw new TypeError("fetch failed");
    const writes = init?.method === "POST" || init?.method === "PUT";
    const before = writes ? await holds() : "";
    const res = await ask(url, init as RequestInit);
    const dto = (await res.clone().json().catch(() => null)) as { id?: string; contentRevision?: string; undoCreate?: object | null } | null;
    const changed = writes && await holds() !== before;
    const lost = loss === "answer" || (changed && saved > 0);
    const sent = writes ? (JSON.parse(String(init?.body)) as { body?: string; html?: string }) : {};
    const put = sent.html?.replace(/<[^>]*>/g, "") ?? sent.body;
    if (writes && res.ok && dto?.id !== undefined) {
      if (changed) own.add(dto.contentRevision!);
      // Both typed the same: the two agree on these newest words, and this device goes on from them.
      else if (!lost && put === words && phone?.id === dto.id && dto.contentRevision === phone.revision) phone = null;
      if (lost && changed) unheard.add(`${init!.method} ${dto.id}`);
      if (!lost) for (const how of init!.method === "PUT" ? ["PUT", "POST"] : ["POST"]) unheard.delete(`${how} ${dto.id}`);
      if (between && changed) { between = false; await phoneEdits(`between ${n}`); }
    }
    if (url.includes("by=create-key") && res.ok) unheard.delete(`POST ${dto!.id!}`);
    if (url.includes("undoCreate=") && dto?.undoCreate) unheard.delete(`PUT ${dto.id!}`);
    if (changed) {
      if (put !== undefined && put !== words) late.push(put);
      if (saved > 0) { saved -= 1; throw new TypeError("fetch failed"); }
    }
    if (loss === "answer") throw new TypeError("fetch failed");
    if (sendUnanswered && url.endsWith("/send")) { sendUnanswered = false; throw new TypeError("fetch failed"); }
    return res;
  };
  const factory = new IDBFactory();
  const open = async () => {
    const store = new IndexedDbMirrorStore({ owner: s.accountId, factory });
    const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "http://localhost", fetch: line }), store, now: () => clock.now(), outboxAutoReplay: false, outboxTransportIsUnreachable: o.desktop === true });
    await engine.start().catch(() => undefined);
    return { engine, store };
  };
  let { engine, store } = await open();

  /* The editor, as both composers behave: it names a letter without a row by its first save's key, takes the
     row that save made, states the version it last saw, and makes a new draft of words refused over another's. */
  let key: string = randomUUID();
  let row = null as { id: string; base: string | null } | null;
  let words = "";
  let names: string[] = [];
  let parts: string[] | null = null;
  const said: string[] = [];
  const history: string[] = [];
  /** Every text that stood here, taken back or not. */
  const typed: string[] = [];
  const updates = new Map<string, string>();
  let told = 0;
  let sendSaid = "";
  const takeRow = (): void => {
    if (row === null) {
      const made = engine.createdDraftOf(key);
      if (made !== null) row = { id: made.id, base: made.revision };
    }
    for (const k of engine.keptAsNewDrafts()) {
      if (row === null || k.row === null || k.from !== row.id) continue;
      if (updates.has(k.key) || (k.restored === true && !kept.has(k.key))) row = { id: k.row, base: k.revision ?? null };
      kept.add(k.key);
    }
  };
  const save = async (): Promise<void> => {
    takeRow();
    const m: Save = {
      kind: "draft_save", draftId: row?.id ?? null, mailboxId, subject: "Plans", body: words, to: [{ name: null, address: "mia@people.example" }], cc: [], bcc: [],
      ...(row?.base ? { ifContentRevision: row.base } : {}),
      ...(o.formatted ? { html: `<p>${words}</p>` } : {}),
      ...(original !== null ? { forwardOfMessageId: original, ...(parts !== null ? { forwardParts: [...parts] } : {}) } : {}),
      ...(names.length > 0 || (row !== null && engine.read().get<EngineDraft>("draft", row.id)?.attachmentNames?.length) ? { attachmentNames: [...names] } : {}),
    };
    const k = row === null ? key : randomUUID();
    if (row !== null) updates.set(k, row.id);
    const r = await engine.mutate(m, { key: k });
    said.push(`${r.status}${r.error ? ` ${r.error.code}` : ""}`);
    if (r.status === "confirmed" && r.entityId) row = { id: r.entityId, base: r.revision ?? null };
    else if (r.status === "rolled_back" && row !== null && (r.error?.code === "draft_changed" || r.error?.code === "draft_sent" || r.error?.code === "not_found")) {
      // Said on screen, and the words go on as a new draft.
      told += 1; key = randomUUID(); row = null;
      await save();
    }
  };
  const mine = async () => (await db.select().from(drafts)).filter((d) => d.accountId === s.accountId);
  /** What the phone last wrote on the letter's draft, and drafts it made for itself. */
  let phone = null as { id: string; body: string; revision: string } | null;
  const theirs = new Map<string, string>();
  let between = false;
  let acted = 0;
  /** The letter as the person saw it at the phone and changed, sent or threw it away: exactly that, text and files, was dealt with. */
  const seenThere = new Set<string>();
  const letterOf = (body: string | null, files: string[] | null | undefined, kept: string[] | null | undefined): string =>
    JSON.stringify([body ?? "", files ?? [], original === null ? null : (kept ?? null)]);
  const kept = new Set<string>();
  const hear = (): void => { for (const k of engine.keptAsNewDrafts()) kept.add(k.key); };
  const phoneRow = async () => (await mine()).find((d) => d.status === "draft" && !theirs.has(d.id));
  const headers = (): Record<string, string> => ({ "content-type": "application/json", "idempotency-key": randomUUID() });
  const phoneEdits = async (body: string): Promise<void> => {
    const d = await phoneRow();
    if (d === undefined) return;
    acted += 1; seenThere.add(letterOf(d.body, d.attachmentNames, d.forwardParts));
    const res = await ask(`http://localhost/drafts/${d.id}`, {
      method: "PUT", headers: headers(),
      body: JSON.stringify({ subject: "Plans", ...(d.html !== null ? { html: `<p>${body}</p>` } : { body }), to: d.to, cc: [], bcc: [] }),
    });
    const { contentRevision: revision } = (await res.json()) as { contentRevision: string };
    // The very version one of this device's saves left is no new word: it went on from exactly that.
    phone = own.has(revision) ? null : { id: d.id, body, revision };
  };

  let n = 0;
  for (const step of steps) {
    clock.advance(500);
    if (step === "type") { n += 1; words = `${words} word${n}`.trim(); history.push(words); typed.push(words); await save(); }
    else if (step === "take back") { if (history.length > 1) { history.pop(); words = history.at(-1)!; await save(); } }
    else if (step === "a file more") { names = [...names, `file${names.length + 1}.pdf`]; if (words !== "") await save(); }
    else if (step === "no file") { if (words !== "") { names = []; await save(); } }
    else if (step === "a file of the forward out") { parts = [PART_ONE]; if (original !== null && words !== "") await save(); }
    else if (step === "every file of the forward out") { parts = []; if (original !== null && words !== "") await save(); }
    else if (step === "every file of the forward in") { parts = parts === null ? null : [PART_ONE, PART_TWO]; if (original !== null && words !== "") await save(); }
    else if (step === "a day passes") { clock.advance(25 * 3_600_000); for (const u of unheard) forgotten.add(u.split(" ")[1]!); unheard.clear(); }
    else if (step === "offline") offline = true;
    else if (step === "online") { offline = false; await engine.flushPending(); }
    else if (step === "lose a request") losses.push("request");
    else if (step === "lose an answer") losses.push("answer");
    else if (step === "lose a saved answer") saved += 1;
    else if (step === "lose the Send's answer") sendUnanswered = true;
    else if (step === "flush") await engine.flushPending();
    else if (step === "sync") await engine.syncOnce().catch(() => undefined);
    else if (step === "restart") { engine.dispose(); store.close(); updates.clear(); ({ engine, store } = await open()); }
    else if (step === "send it" || step === "throw it away" || step === "add a last word and send it") {
      takeRow();
      // Typed and sent at once: no save holds it, only the Send.
      if (step === "add a last word and send it") words = `${words} last`;
      // Without a row, the first save that waits is taken back (the send carries its words, a discard ends them), or the send names it.
      const names = o.carried === true && step !== "throw it away" && row === null;
      if (row === null && !names) await engine.withdrawQueued(key);
      if (step === "throw it away") { if (row !== null) await engine.mutate({ kind: "draft_discard", draftId: row.id }); }
      else {
        const ended = (r: { status: string; error?: { code?: string | null } | undefined }): void => { sendSaid = `${r.status} ${r.error?.code ?? ""}`.trim(); };
        ended(await engine.mutate({
          kind: "mail_send", inReplyTo: null, mailboxId, subject: "Plans", body: words, to: [{ name: null, address: "mia@people.example" }],
          ...(o.formatted ? { html: `<p>${words}</p>` } : {}), ...(names ? { draftCreateKey: key, draftCreateAt: clock.now().getTime() } : {}),
          ...(row !== null ? { draftId: row.id, ...(row.base ? { ifContentRevision: row.base } : {}) } : {}),
        }, { onSettled: ended }));
      }
    } else if (step === "the phone edits") await phoneEdits(`phone ${n}`);
    else if (step === "the phone types what stood here") { if (typed.length > 1) await phoneEdits(typed[typed.length - 2]!); }
    else if (step === "the phone saves in between") between = true;
    else if (step === "the phone writes the same in a draft of its own") {
      const res = await ask("http://localhost/drafts", {
        method: "POST", headers: headers(),
        body: JSON.stringify({ mailboxId, subject: "Plans", ...(o.formatted ? { html: `<p>${words}</p>` } : { body: words }), to: [{ name: null, address: "mia@people.example" }], cc: [], bcc: [] }),
      });
      theirs.set(((await res.json()) as { id: string }).id, words);
    } else {
      const d = await phoneRow();
      if (d === undefined) continue;
      acted += 1; seenThere.add(letterOf(d.body, d.attachmentNames, d.forwardParts)); phone = null;
      if (step === "the phone sends") await ask(`http://localhost/drafts/${d.id}/send`, { method: "POST", headers: headers(), body: "{}" });
      else await ask(`http://localhost/drafts/${d.id}`, { method: "DELETE", headers: headers() });
    }
    // The composer follows its letter as the engine names it, and its device keeps that.
    takeRow(); hear();
  }
  if (o.releasedVersionAfter === true) {
    /* THE VERSION BEFORE THIS LEDGER TAKES THE DISK OVER. It reads a waiting save's key and mutation alone: a create goes
       under that key, an edit on the version it names, and an edit refused as changed or sent becomes a new draft. */
    hear(); engine.dispose();
    const rows = store.entries<{ key: string; mutation: Save; withdrawn?: boolean }>(OUTBOX_TYPE).map((e) => e.entity);
    store.close();
    const post = (path: string, method: string, key: string, body: unknown): Promise<Response> =>
      ask(`http://localhost${path}`, { method, headers: { "content-type": "application/json", "idempotency-key": key }, body: JSON.stringify(body) });
    for (const e of rows) {
      if (e.mutation.kind !== "draft_save" || e.withdrawn === true) continue;
      const { kind: _kind, draftId, ...m } = e.mutation;
      if (draftId === null) { await post("/drafts", "POST", e.key, m); continue; }
      const res = await post(`/drafts/${draftId}`, "PUT", e.key, m);
      const { ifContentRevision: _version, ...fresh } = m;
      if (res.status === 409) await post("/drafts", "POST", randomUUID(), fresh);
    }
    const all = (await mine()).filter((d) => d.status === "draft" || d.status === "sent").map((d) => d.body ?? "");
    return { words: seenThere.has(letterOf(words, names, parts)) ? "" : words, all, late };
  }
  // Everything is well again.
  offline = false; losses.length = 0; saved = 0;
  for (let i = 0; i < 6; i++) {
    clock.advance(60_000); await engine.flushPending(); await engine.syncOnce().catch(() => undefined);
    // The desktop app gives up on a change after a day without its server and offers Try again.
    if (i === 2) for (const a of engine.abandoned()) if (a.retryable && a.error.code === "network") await engine.retryAbandoned(a.id);
  }
  takeRow(); hear();
  const held = await mine();
  const out = {
    words: seenThere.has(letterOf(words, names, parts)) ? "" : words, names, parts: original === null ? null : parts, late, told: Math.min(acted, told + kept.size), acted,
    writtenOver: [...(phone === null ? [] : [[phone.id, phone.body] as const]), ...theirs]
      .filter(([id, body]) => held.find((d) => d.id === id)?.body !== body).map(([, body]) => body),
    /** Drafts of the letter beyond the phone's own ones and those no receipt was left for. */
    ours: held.filter((d) => d.status === "draft" && !theirs.has(d.id) && !forgotten.has(d.id)).length,
    drafts: held.filter((d) => d.status === "draft").map((d) => ({ body: d.body ?? "", names: d.attachmentNames ?? [], parts: d.forwardParts ?? null, ...(theirs.has(d.id) ? { theirs: true } : {}) })),
    sent: held.filter((d) => d.status === "sent").map((d) => d.body ?? ""),
    shown: engine.read().entries<EngineDraft>("draft").map((e) => e.entity).filter((d) => d.status === "draft").map((d) => d.body ?? "").sort(),
    waits: engine.pendingMutations().map((p) => p.mutation.kind), records: engine.abandoned().map((a) => `${a.mutation.kind} ${a.error?.code ?? ""}: ${(a.mutation as Save).body}`),
    said, sendSaid, forgotten: forgotten.size,
  };
  engine.dispose(); store.close();
  return { ...out, went: delivered.filter((t) => t === `${out.words}` || t.startsWith(`${out.words}\n`)).length };
}

/** What is wrong at the end, in words; nothing is the rule kept. */
type Ended = Extract<Awaited<ReturnType<typeof letter>>, { drafts: unknown }>;
const ended = async (...a: Parameters<typeof letter>): Promise<Ended> => await letter(...a) as Ended;
function broken(o: Ended): string[] {
  const wrong: string[] = o.late.map((w) => `words taken back were put on the account: "${w}"`);
  if (o.words !== "") {
    const holding = o.drafts.filter((d) => d.body === o.words && d.theirs !== true);
    const files = (d: { names: string[]; parts: string[] | null }): string => JSON.stringify([d.names, d.parts]);
    const holds = holding.find((d) => files(d) === files(o)) ?? holding[0];
    // Words typed into a draft another device threw away stand in the list of what could not be saved, to keep as new.
    if (holds === undefined && !o.sent.includes(o.words) && !(o.acted > 0 && o.records.includes(`draft_save not_found: ${o.words}`))) wrong.push(`the last words "${o.words}" are in no draft and were not sent`);
    if (holds !== undefined && files(holds) !== files(o)) wrong.push(`its files say ${files(holds)}, not ${files(o)}`);
  }
  if (o.sendSaid === "confirmed" && o.drafts.some((d) => d.body === o.words && d.theirs !== true)) wrong.push("it was sent, and stands in Drafts as if it still waited");
  // One device alone: what it sent leaves nothing in Drafts, older words of the letter included.
  if (o.went > 0 && o.acted === 0 && o.ours > 0) wrong.push(`it was sent, and ${o.ours} of it stayed in Drafts`);
  for (const body of o.writtenOver) wrong.push(`the phone's words "${body}" are gone`);
  if (o.ours > 1 + o.told) wrong.push(`${o.ours} drafts of one letter, ${o.told} conflicts told`);
  if (o.waits.length > 0) wrong.push(`still waiting: ${o.waits.join(", ")}`);
  if (JSON.stringify(o.shown) !== JSON.stringify(o.drafts.map((d) => d.body).sort())) wrong.push(`the app shows ${JSON.stringify(o.shown)}`);
  return wrong;
}

/** A day after a save nobody can prove any more, a Send over it is refused by name, and its words stand in a draft. */
const keptInstead = (o: Ended): boolean => o.forgotten > 0 && o.went === 0 && o.sendSaid === "rolled_back draft_changed" && broken(o).length === 0;

const PEOPLE: Step[] = ["type", "type", "type", "take back", "a file more", "no file", "a file of the forward out", "every file of the forward out", "every file of the forward in"];
const LINE: Step[] = ["offline", "online", "lose a request", "lose an answer", "lose a saved answer", "flush", "flush", "sync", "restart", "a day passes"];
const PHONE: Step[] = ["the phone edits", "the phone types what stood here", "the phone saves in between", "the phone writes the same in a draft of its own", "the phone sends", "the phone discards"];
const RUNS = process.env.RUNS === undefined ? undefined : Number(process.env.RUNS);
/** The seeds of one test, `few` of them unless more are asked for. */
const seeds = (few: number): number[] => Array.from({ length: RUNS ?? few }, (_, i) => Number(process.env.FROM ?? 1) + i);
function drawn(seed: number, from: readonly Step[], length: number): Step[] {
  const roll = numbers(seed);
  return ["type", ...Array.from({ length }, () => from[Math.floor(roll() * from.length)]!)];
}

describe("the last words a person typed are in a draft or were sent", () => {
  it.each<[string, Step[]]>([
    ["two answers lost, then back to the first words", ["lose a saved answer", "type", "lose a saved answer", "type", "take back", "flush"]],
    ["two answers lost, then other words", ["lose a saved answer", "type", "lose a saved answer", "type", "type", "flush"]],
    ["the phone sends the first words while later ones wait", ["lose an answer", "type", "offline", "type", "the phone sends", "online"]],
    ["the phone edits while later words are being saved", ["lose an answer", "type", "the phone edits", "type"]],
    ["the phone types what was replaced here and never arrived", ["type", "offline", "type", "type", "the phone types what stood here", "online"]],
    ["words taken back while the connection comes and goes, and the phone sends what is there", ["offline", "type", "type", "take back", "type", "lose a request", "online", "the phone sends", "flush"]],
    ["every file of a forward taken out after the first answer was lost", ["lose a saved answer", "type", "every file of the forward out", "flush"]],
    ["a day without a connection after the first answer was lost", ["lose a saved answer", "type", "offline", "type", "a day passes", "online", "sync", "flush"]],
    ["the same in the desktop app, which gives up on other changes after a day", ["lose a saved answer", "type", "offline", "type", "a day passes", "online", "flush", "sync", "flush"]],
    ["the desktop app lists a save it gave up on, and Try again comes after newer words", ["offline", "type", "a day passes", "flush", "type"]],
    ["the desktop app lists a save it gave up on, and a Send that names it goes out", ["offline", "type", "a day passes", "flush", "online", "send it"]],
    ["a save waits, the Send after it arrives and its answer is lost", ["type", "lose a request", "type", "lose the Send's answer", "add a last word and send it"]],
    ["the same, and the desktop app gave up on that Send after a day", ["type", "lose a request", "type", "lose the Send's answer", "add a last word and send it", "offline", "a day passes", "flush", "online"]],
    ["a Send a day after an answer was lost takes the save that waits before it along", ["type", "type", "lose an answer", "take back", "a day passes", "offline", "a file more", "send it"]],
    ["a day without a connection, nothing of it ever arrived", ["offline", "type", "type", "a day passes", "online", "sync", "flush"]],
    ["a file taken out after the first answer was lost", ["a file more", "lose an answer", "type", "no file", "flush"]],
  ])("%s", async (what, steps) => {
    const o = await ended(steps, { forward: steps.some((x) => x.includes("forward")), desktop: what.includes("desktop"), carried: what.includes("that names it") });
    expect({ broken: broken(o), o }).toEqual({ broken: [], o });
    if (what.includes("the same in the desktop")) expect(o.records).toEqual([]);
  });

  it.each<["send it" | "throw it away" | "add a last word and send it"]>([["send it"], ["throw it away"], ["add a last word and send it"]])("one device, a bad line, then \"%s\": nothing of the letter stays behind", async (end) => {
    const found: string[] = [];
    for (const seed of seeds(30)) {
      // Every other letter loses the answer to its very first save.
      const steps: Step[] = [...(seed % 2 === 0 ? ["lose an answer" as const] : []), ...drawn(seed, [...PEOPLE, ...LINE], seed % 3 === 0 ? 9 : 3),
        // Every other Send arrives and its answer does not, and some of these devices end before they ask again.
        ...(seed % 4 < 2 ? ["lose the Send's answer" as const] : []), end, ...(seed % 3 === 1 ? ["restart" as const] : []),
        // The desktop app gives up on what a day without its server left waiting, a Send too.
        ...(seed % 7 === 0 ? ["offline" as const, "a day passes" as const, "flush" as const, "online" as const] : [])];
      const o = await ended(steps, { formatted: seed % 4 < 2, carried: seed % 5 < 3, desktop: seed % 7 === 0 });
      // A Send that never left and was given up on after a day stands listed with its words, to be tried again.
      if (o.went === 0 && o.waits.length === 0 && o.records.some((r) => r === `mail_send send_unverified: ${o.words}`)) continue;
      // Refused by name after a day over a save nobody can prove any more: its editor still holds the words, the last one too.
      if (end === "add a last word and send it" && o.forgotten > 0 && o.went === 0 && o.ours === 0 && o.waits.length === 0 && o.sendSaid === "rolled_back draft_changed") continue;
      const wrong = [
        ...(o.ours > 0 && !keptInstead(o) ? [`${o.ours} left in Drafts: ${JSON.stringify(o.drafts.map((d) => d.body))}`] : []),
        ...(o.went === (end === "throw it away" ? 0 : 1) || keptInstead(o) ? [] : [`it went ${o.went} times`]),
        ...(o.waits.length > 0 ? [`still waiting: ${o.waits.join(", ")}`] : []),
      ];
      if (wrong.length > 0) found.push(`seed ${seed}: ${wrong.join("; ")}\n    ${steps.join(", ")}\n    records ${JSON.stringify(o.records)} sent ${JSON.stringify(o.sent)} said ${o.said.join("|")}, the Send ${o.sendSaid}`);
    }
    expect(found, `${found.length} broke the rule`).toEqual([]);
  }, 600_000);

  it("a released version that takes the waiting saves over has the last words as well: random orders", async () => {
    const found: string[] = [];
    for (const seed of seeds(40)) {
      // An answer is lost early, and the device closes on newer words that never left it.
      const steps: Step[] = [
        ...(seed % 2 === 0 ? ["lose a saved answer" as const] : []), ...drawn(seed, [...PEOPLE, ...LINE.filter((x) => x !== "a day passes")], seed % 5),
        ...(seed % 4 < 2 ? ["lose an answer" as const] : []), "type", "offline", seed % 3 === 0 ? "take back" : "type",
      ];
      const o = await letter(steps, { releasedVersionAfter: true }) as { words: string; all: string[] };
      if (o.words !== "" && !o.all.includes(o.words)) found.push(`seed ${seed}: the last words "${o.words}" are not among ${JSON.stringify(o.all)}\n    ${steps.join(", ")}\n    -`);
    }
    expect(found, `${found.length} lost their last words`).toEqual([]);
  }, 600_000);

  it.each<[string, readonly Step[], number, number]>([
    ["one device, a bad line", [...PEOPLE, ...LINE], 40, 14],
    ["a phone beside it", [...PEOPLE, ...LINE, ...PHONE], 40, 16],
  ])("%s: random orders", async (_what, from, few, length) => {
    const found: string[] = [];
    for (const seed of seeds(few)) {
      const steps = drawn(seed, from, length);
      const o = await ended(steps, { forward: seed % 3 === 0, formatted: seed % 2 === 0, desktop: seed % 7 === 0 });
      const wrong = broken(o);
      if (wrong.length > 0) found.push(`seed ${seed}: ${wrong.join("; ")}\n    ${steps.join(", ")}\n    drafts ${JSON.stringify(o.drafts)} sent ${JSON.stringify(o.sent)} records ${JSON.stringify(o.records)} said ${o.said.join("|")}`);
    }
    expect(found, `${found.length} orders broke the rule`).toEqual([]);
  }, 600_000);
});
