/** @vitest-environment jsdom */
/**
 * UNDO THE WHOLE PICK WHILE NEW LETTERS ARRIVE: a person marks a run over the route's 200-id cap
 * read — two chunks — new mail lands at the top while the answers are on their way, and Undo is
 * pressed. Told over the real engine, verb and Undo door against the real API; everything a person
 * does is drawn from a seed, and the end is judged by what each device's own request function was
 * answered. A failure names its seed and its numbered steps.
 *
 * The outbox gate serializes the chunk dispatches, so the story answers them in the engine's order.
 * The refusal — a letter the second device erases mid-flight — makes the server answer 404 for its whole
 * chunk, which the engine settles as silent: the press counts the chunk landed, and Undo asks for both.
 */
import type { EngineMessage } from "@ohmail/wire";
import type { ToastOptions } from "@ohmail/ui";
import { randomUUID } from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useEffect, useState } from "react";
import { render } from "@testing-library/react";
import { HttpAdapter, IndexedDbMirrorStore, MARK_SEEN_CHUNK, OhmailEngine, type FetchLike } from "@ohmail/client-engine";
import { placeLabel } from "@ohmail/app-logic/text/format";
import { useShellDispatch, type ShellDispatch } from "@ohmail/app-logic/press/shell-dispatch";
import { runBulkAction } from "../packages/app-logic/src/press/selection-verbs.js";
import { markSeenOver } from "../packages/app-logic/src/reader/mark-seen.js";
import { setRead, type VerbContext } from "../packages/app-logic/src/press/verb-context.js";
import { folderState, messages as messageRows, recordChanges } from "@trafficflow/db";
import { apiRoutes, createApp, type ApiDeps } from "@trafficflow/api";
import { FIXED_NOW, makeDeps, seedMailbox, seedMessage, seedSession } from "../packages/api/test/helpers.js";
import { eq } from "../packages/services/test/helpers.js";
import messages from "../apps/webapp/messages/en.json";
import { settleFirstPaint } from "../apps/webapp/test/_first-paint.js";

const app = createApp(apiRoutes);
const h = createElement;
/** One account's run of letters; the shell's journal scope. */
const SCOPE = "acct-pick-undo-arrivals";
const TOTAL = 203;
/** The age at which the server starts comparing decisions (PRESS_AGED_MS: a day minus an hour). */
const AGED_MS = 23 * 3_600_000;
/* A real macrotask turn whatever the file does to the clock, read when this module loads. */
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/* The production English words, read from the same catalog the shell mounts; the catalog's one
   ICU plural shape (count-plural one/other) resolves at its own count, the rest replace {name}. */
const catalog = messages as Record<string, unknown>;
const translate = (key: string, values?: Record<string, string | number | boolean | Date | null | undefined>): string => {
  const hit = key.split(".").reduce<unknown>((node, part) =>
    typeof node === "object" && node !== null ? (node as Record<string, unknown>)[part] : undefined, catalog);
  if (typeof hit !== "string") return key;
  if (values === undefined) return hit;
  let text = hit;
  const plural = /\{count, plural,\s*one \{([^}]*)\}\s*other \{([^}]*)\}\}/.exec(hit);
  if (plural !== null && typeof values.count === "number") {
    const branch = (values.count === 1 ? plural[1]! : plural[2]!).replace(/#/g, String(values.count));
    text = hit.slice(0, plural.index) + branch + hit.slice(plural.index + plural[0].length);
  }
  return text.replace(/\{(\w+)\}/g, (whole, name) => String(values[name] ?? whole));
};
/** Numbers from a seed (mulberry), the same generator the last-words story draws from. */
const numbers = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const [seedFrom, seedTo] = (process.env.STORY_SEEDS ?? "31-31").split("-").map(Number);
const seeds = Array.from({ length: seedTo! - seedFrom! + 1 }, (_, i) => seedFrom! + i);
/** PGlite's template dance: every makeDeps call in this file runs with the template off. */
const withoutTemplate = async <T,>(work: () => Promise<T>): Promise<T> => {
  const flag = process.env.OHMAIL_PGLITE_TEMPLATE;
  process.env.OHMAIL_PGLITE_TEMPLATE = "0";
  try { return await work(); }
  finally { if (flag === undefined) delete process.env.OHMAIL_PGLITE_TEMPLATE; else process.env.OHMAIL_PGLITE_TEMPLATE = flag; }
};

type Rec = { method: string; ids: string[] | null; unread: boolean | null; age: string | null; status: number | null; chunk: number };
type Hold = { rec: Rec; url: string; init: RequestInit | undefined; headers: Headers; settled: boolean; resolve: (r: Response) => void };
type Opts = { undoBefore: boolean; refuse: boolean; age: boolean };
/**
 * The store rotates: one in-process PGlite connection, after some 160 rounds of this load, goes dumb —
 * every query answers an empty result set, `select 1` and the catalogs included — so each window of
 * rounds gets a fresh store, far inside the measured point.
 */
const ROTATE = 40;
let dbStore: Awaited<ReturnType<typeof makeDeps>>["db"] | null = null, onStore = 0;
let teardowns: Array<() => Promise<void>> = [];
let beforeSettlement = 0, afterSettlement = 0;
beforeEach(() => { teardowns = []; });
afterEach(async () => {
  for (const stop of [...teardowns].reverse()) {
    try { await stop(); } catch { /* cleanup must not mask the run's own answer */ }
  }
  teardowns = [];
  vi.useRealTimers();
  window.localStorage.clear();
});
describe("undo the whole pick while new letters arrive", () => {
  it.each(seeds)("Undo before the second answer belongs to this pick, seed %i", (seed) => round(seed, { undoBefore: true, refuse: false, age: false }), 120_000);
  it.each(seeds)("an arrival between chunks is never included by row position, seed %i", (seed) => round(seed, { undoBefore: false, refuse: false, age: false }), 120_000);
  it.each(seeds)("a chunk refused for one erased letter changes nothing, and Undo puts the other back, seed %i", (seed) => round(seed, { undoBefore: false, refuse: true, age: false }), 120_000);
  it.each(seeds)("letters already read and a newer decision keep their own state, seed %i", (seed) => round(seed, { undoBefore: false, refuse: false, age: true }), 120_000);
  it("the run presses Undo both before and after settlement", () => {
    expect(beforeSettlement, "no seed pressed Undo before the last answer").toBeGreaterThan(0);
    expect(afterSettlement, "no seed pressed Undo after the answers").toBeGreaterThan(0);
  });
});

async function round(seed: number, opts: Opts): Promise<void> {
  const steps: string[] = []; let stepN = 0;
  const step = (what: string): void => { steps.push(`${++stepN}. ${what}`); };
  const fail = (what: string): never => { throw new Error(what); };
  try {
    if (dbStore === null || onStore >= ROTATE) { dbStore = null; onStore = 0; }
    const riding = dbStore;
    const { db, deps, clock } = await withoutTemplate(() => makeDeps(FIXED_NOW, {}, riding === null ? {} : { db: riding }));
    dbStore = db; onStore += 1;
    /* The API binds a request's handle as it runs: every request takes its own copy of the deps. */
    const apiDeps = (): ApiDeps => ({ ...(deps as ApiDeps), session: null, idempotency: null });
    const session = await seedSession(db, { now: FIXED_NOW, accessExpiresAt: new Date(FIXED_NOW.getTime() + 90 * 86_400_000) });
    const mailboxId = await seedMailbox(db, { accountId: session.accountId, folders: [{ folder: "INBOX" }] });
    step("seed the account, its mailbox and the run");
    /* The draw: everything a person could do at the moment they do it. */
    const rng = numbers(seed);
    const pick = 201 + Math.floor(rng() * 3);
    const start = Math.floor(rng() * (TOTAL - pick + 1));
    const arrivals = 1 + Math.floor(rng() * 4);
    const pullAgain = rng() < 0.5;
    const refuse = opts.refuse ? (rng() < 0.5 ? 0 : 1) : -1;
    const gap = 30_000 + Math.floor(rng() * 30) * 1000;
    const secondCount = 1 + Math.floor(rng() * 3);
    step(`draw: a pick of ${pick} from row ${start}, ${arrivals} arrivals, another pull ${pullAgain ? "yes" : "no"}, ${refuse < 0 ? "no refusal" : `chunk ${refuse} refused`}, the gap ${gap}ms, ${secondCount} letters for the second device`);
    /* The run: a mixture of read/unread, the tail forced unread so the way back is never empty, one picked letter forced read so "already read" is never vacuous. */
    const unreadAt = Array.from({ length: TOTAL }, () => rng() < 0.62);
    for (let i = TOTAL - 3; i < TOTAL; i++) unreadAt[i] = true;
    unreadAt[start] = false;
    const values: Array<typeof messageRows.$inferInsert> = [];
    for (let i = 0; i < TOTAL; i++) {
      const at = new Date(FIXED_NOW.getTime() + i * 1000);
      values.push({
        accountId: session.accountId, mailboxId, bodyHash: "seed-hash", dedupKey: `seed:${randomUUID()}`,
        subject: `letter number ${i}`, fromAddress: `sender-${i}@people.example`, date: at, arrivedAt: at,
        unread: unreadAt[i]!, snippet: "seed snippet", threadId: null, noAi: false, noKb: false,
        sensitivityCategory: null, nativeLocator: { folder: "INBOX", ref: `1:${i + 1}` },
      });
    }
    const inserted = await db.insert(messageRows).values(values).returning({ id: messageRows.id });
    if (inserted.length !== TOTAL) fail(`the seed inserted ${inserted.length} letters`);
    await db.insert(folderState).values(inserted.map((m) => ({
      messageId: m!.id, accountId: session.accountId, desiredFolder: "INBOX", observedFolder: "INBOX",
      lastSetBy: "us", reconcileStatus: "reconciled",
    })));
    const letters: Array<{ id: string; unread: boolean }> = inserted.map((m, i) => ({ id: m!.id, unread: unreadAt[i]! }));
    const seedUnread = new Map(letters.map((l) => [l.id, l.unread]));
    const pickIds = letters.slice(start, start + pick).map((l) => l.id);
    const chunks: string[][] = [];
    for (let i = 0; i < pickIds.length; i += MARK_SEEN_CHUNK) chunks.push(pickIds.slice(i, i + MARK_SEEN_CHUNK));
    const victimSlot = Math.floor(rng() * 3);
    const victim = refuse >= 0 ? chunks[refuse]![victimSlot % chunks[refuse]!.length]! : null;
    vi.useFakeTimers();
    const offline = { value: false };
    const records: Rec[] = [];
    const holds: Hold[] = [];
    const toasts: Array<{ message: string; opts: ToastOptions | undefined }> = [];
    const otherRecords: Array<{ ids: string[]; unread: boolean; status: number }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      if (offline.value) throw new TypeError("fetch failed");
      const method = init?.method ?? "GET";
      const path = new URL(url).pathname;
      const headers = new Headers(init?.headers as HeadersInit | undefined);
      headers.set("authorization", `Bearer ${session.token}`);
      const rec: Rec = { method, ids: null, unread: null, age: headers.get("x-ohmail-press-age"), status: null, chunk: -1 };
      records.push(rec);
      if (method === "PATCH" && path === "/messages") {
        const body = JSON.parse(String(init?.body)) as { ids: string[]; unread: boolean };
        rec.ids = body.ids; rec.unread = body.unread;
        if (body.unread === false) {
          /* The press's own chunks: held at the boundary until the story answers them. */
          rec.chunk = pickIds.indexOf(body.ids[0]!) >= MARK_SEEN_CHUNK ? 1 : 0;
          return new Promise<Response>((resolve) => { holds.push({ rec, url, init, headers, settled: false, resolve }); });
        }
      }
      const res = await app.handle(new Request(url, { ...init, headers }), apiDeps());
      rec.status = res.status;
      return res;
    };
    const answerHold = async (hold: Hold): Promise<void> => {
      if (hold.settled) return;
      hold.settled = true;
      const res = await app.handle(new Request(hold.url, { ...hold.init, headers: hold.headers }), apiDeps());
      hold.rec.status = res.status; hold.resolve(res);
    };
    /* The second device: its own request function over the same API, answered on its own record. */
    const askOther = async (ids: string[], unread: boolean): Promise<number> => {
      const res = await app.handle(new Request("http://localhost/messages", {
        method: "PATCH", body: JSON.stringify({ ids, unread }),
        headers: { "content-type": "application/json", "idempotency-key": randomUUID(), authorization: `Bearer ${session.token}` },
      }), apiDeps());
      otherRecords.push({ ids, unread, status: res.status });
      return res.status;
    };
    const factory = new IDBFactory();
    const store = new IndexedDbMirrorStore({ owner: session.accountId, factory });
    const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "http://localhost", fetch: fetchImpl }), store, now: () => clock.now(), outboxAutoReplay: false });
    teardowns.push(async () => { engine.dispose(); store.close(); });
    const dispatchRef: { current: ShellDispatch | null } = { current: null };
    const toast = (message: string, o?: ToastOptions): void => { toasts.push({ message, opts: o }); };
    function Probe(): null {
      const [, setV] = useState(0);
      useEffect(() => engine.subscribe(() => setV((x) => x + 1)), []);
      const reader = engine.read();
      dispatchRef.current = useShellDispatch({ engine, reader, t: translate, placeLabel, demo: false, refreshFacts: () => {}, scope: SCOPE, toast });
      return null;
    }
    const view = render(h(Probe));
    teardowns.push(async () => { await act(async () => { view.unmount(); }); });
    const advanceWhile = async <T,>(work: Promise<T>): Promise<T> => {
      let done = false;
      void work.then(() => { done = true; }, () => { done = true; });
      for (let i = 0; i < 20_000 && !done; i++) await vi.advanceTimersByTimeAsync(5);
      if (!done) throw new Error("the work never settled under the clock");
      return await work;
    };
    const drain = async (ms: number): Promise<void> => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
        await new Promise((resolve) => { realSetTimeout(resolve, 0); });
      });
    };
    const pump = async (until: () => boolean, what: string, budget = 8000): Promise<void> => {
      for (let w = 0; !until() && w < budget; w += 10) await drain(10);
      if (!until()) fail(`waited too long for ${what}; the screen holds: ${JSON.stringify(toasts.map((x) => x.message))}`);
    };
    const pull = async (): Promise<void> => { await act(async () => { await advanceWhile(engine.syncOnce()); }); };
    const mirrorUnread = (): Map<string, boolean> =>
      new Map(engine.read().entries<EngineMessage>("message").map(({ entity: m }) => [m.id, m.unread]));
    step("start the engine and sync the run");
    await act(async () => { await advanceWhile(engine.start()); });
    await act(async () => { await advanceWhile(engine.syncOnce()); });
    await act(async () => { await advanceWhile(engine.hydrate()); });
    await drain(50); await settleFirstPaint(); await drain(50);
    dispatchRef.current!.rosterRef.current = { kind: "absent" };
    await pump(() => engine.read().entries<EngineMessage>("message").length >= TOTAL, "the mirror to hold the run");
    const cx: VerbContext = {
      engine, press: dispatchRef.current!, rulesTravel: false, t: translate, toast,
      consent: { resurfaceTime: null, known: false, standalone: false, dormancyDays: 0, screeningBaselineAt: null, screeningScope: "window", foldersEnabled: false },
      demo: false, nowAt: () => clock.now(), tags: [], ownAddresses: [], surfaceById: new Map(),
      markSeen: markSeenOver(dispatchRef.current!), offOhbox: false, letterUp: null, closeLetterUp: () => {}, answer: () => {},
    };
    /* The way back, read off the mirror the verb reads, BEFORE the press. */
    const pre = setRead(cx);
    for (const l of letters) if (pre.get<EngineMessage>("message", l.id)?.unread !== l.unread) fail("the mirror did not hold the seeded state of a letter");
    const flipped = new Set(pickIds.filter((id) => pre.get<EngineMessage>("message", id)?.unread === true));
    const inverseOf = (chunk: string[]): string[] => chunk.filter((id) => flipped.has(id));
    const secondIds = new Set<string>();
    const flipList = [...flipped];
    for (let i = 0; i < secondCount; i++) secondIds.add(flipList[Math.floor(rng() * flipList.length)]!);
    step(`the press flips ${flipped.size} of ${pickIds.length}; the way back per chunk: ${chunks.map((c, i) => inverseOf(c).length).join(" + ")}`);
    /* What each answer must be, drawn: the erased letter's chunk refuses (404); an aged way back whose every id the second device read is the stale press (409); the rest land. */
    const expectedInverses = chunks.map(inverseOf).filter((ids) => ids.length > 0);
    const expectedStatusOf = (ids: string[]): number => {
      if (victim !== null && ids.includes(victim)) return 404;
      if (opts.age && ids.every((id) => secondIds.has(id))) return 409;
      return 200;
    };
    const sentence = translate("ohbox.toastBulkRead", { count: pick });
    const notBack = expectedInverses.filter((ids) => expectedStatusOf(ids) !== 200).length;
    const what = sentence.replace(/[.…]$/u, "");
    const report = notBack > 0 ? translate("ohbox.pressPartlyRefused", { count: notBack })
      : what.length <= 32 ? translate("ohbox.toastUndoneWhat", { what }) : translate("ohbox.toastUndone");
    step(`press mark-read over the ordered copy of ${pickIds.length} ids (chunks ${chunks.map((c) => c.length).join(" + ")})`);
    const orderedCopy = [...pickIds];
    let took = false;
    await act(async () => { took = runBulkAction(cx, "read", orderedCopy, { rows: orderedCopy.length }); });
    expect(took, `seed ${seed}: the press was refused at the selection`).toBe(true);
    await pump(() => holds.length >= 1, "the first chunk's request to leave");
    expect(holds[0]!.rec.chunk, `seed ${seed}: the first request was not the first chunk`).toBe(0);
    expect(holds[0]!.rec.ids, `seed ${seed}: the first chunk did not carry its ids in order`).toEqual(chunks[0]!);
    expect(holds[0]!.rec.unread, `seed ${seed}: the press did not mark read`).toBe(false);
    /* The arrivals land between the chunks: the device follows what it reads. */
    const arrivalIds: string[] = [];
    for (let i = 0; i < arrivals; i++) {
      const at = new Date(FIXED_NOW.getTime() + 86_400_000 + i * 1000);
      const m = await seedMessage(db, {
        accountId: session.accountId, mailboxId, subject: "new arrival at the top", fromAddress: `newarrival-${i}@people.example`,
        date: at, arrivedAt: at, unread: true, folder: "INBOX", nativeLocator: { folder: "INBOX", ref: `2:${i + 1}` },
      });
      arrivalIds.push(m.id);
      await db.transaction(async (tx) => { await recordChanges(tx, [{ accountId: session.accountId, entityType: "message", entityId: m.id, op: "create", meta: null }]); });
    }
    step(`${arrivals} letters arrive at the top; the device pulls and follows what it reads`);
    await pull();
    await pump(() => arrivalIds.every((id) => engine.read().get<EngineMessage>("message", id) !== undefined), "the arrivals to reach the mirror");
    if (pullAgain) { step("pull again"); await pull(); }
    const answerChunk = async (idx: number): Promise<void> => {
      const hold = holds.find((x) => x.rec.chunk === idx)!;
      if (refuse === idx) {
        step(`the second device erases one letter of chunk ${idx} while its answer is on its way`);
        await db.delete(folderState).where(eq(folderState.messageId, victim));
        await db.delete(messageRows).where(eq(messageRows.id, victim));
        step(`answer chunk ${idx}: the server refuses the request`);
      } else step(`answer chunk ${idx}`);
      await answerHold(hold);
      expect(hold.rec.status, `seed ${seed}: chunk ${idx} was answered otherwise than the story says`).toBe(refuse === idx ? 404 : 200);
    };
    await answerChunk(0);
    await pump(() => holds.length >= 2, "the second chunk's request to leave");
    expect(holds[1]!.rec.chunk, `seed ${seed}: the second request was not the second chunk`).toBe(1);
    expect(holds[1]!.rec.ids, `seed ${seed}: the second chunk did not carry its ids in order`).toEqual(chunks[1]!);
    expect(holds[1]!.rec.unread, `seed ${seed}: the press did not mark read`).toBe(false);
    const offerRaised = () => toasts.some((t) => t.opts?.actionKey === "z");
    const undoRecs = () => records.filter((r) => r.method === "PATCH" && r.unread === true);
    if (opts.undoBefore) {
      /* The reservation was made at the press: this act is this pick's, and nothing leaves for the
         way back before the pick has answered. */
      step("press Undo before the second answer"); let before = false;
      await act(async () => { before = dispatchRef.current!.runArmedUndo(); });
      expect(before, `seed ${seed}: the press before the answer did not take this pick`).toBe(true); beforeSettlement += 1;
      expect(undoRecs().length, `seed ${seed}: the Undo left before the pick had answered`).toBe(0);
      await answerChunk(1);
    } else {
      await answerChunk(1);
      await pump(() => offerRaised(), "the Undo offer to be raised");
      if (opts.age) { step("the line goes dead"); offline.value = true; }
      step("press Undo after the answers"); let after = false;
      await act(async () => { after = dispatchRef.current!.runArmedUndo(); });
      expect(after, `seed ${seed}: the press after the answers did not take the offer`).toBe(true); afterSettlement += 1;
      if (opts.age) {
        await pump(() => engine.pendingMutations().length > 0, "the Undo to queue");
        step("the gap passes while the device is offline"); clock.advance(gap);
        step("the second device reads its letters");
        expect(await askOther([...secondIds], false), `seed ${seed}: the second device's read was refused`).toBe(200);
        step("a day passes"); clock.advance(25 * 3_600_000);
        step("the line comes back and the queue flushes"); offline.value = false;
        await act(async () => { await advanceWhile(engine.flushPending()); });
      }
    }
    step("a final pull, so the device follows what it reads");
    await pull();
    await act(async () => { await advanceWhile(engine.flushPending()); });
    await pump(() => undoRecs().length >= expectedInverses.length && undoRecs().every((r) => r.status !== null), "every Undo request to be answered");
    expect(engine.pendingMutations().length, `seed ${seed}: work still waits on the device`).toBe(0);
    /* The way back: one request per chunk the press counted, carrying exactly that chunk's flipped
       ids in order — never the rows' current positions, which the arrivals have shifted. */
    expect(undoRecs().length, `seed ${seed}: the Undo did not send one way back per counted chunk`).toBe(expectedInverses.length);
    for (const r of undoRecs()) {
      const match = expectedInverses.find((w) => w.length === r.ids!.length && w.every((id, i) => r.ids![i] === id));
      expect(match, `seed ${seed}: an Undo request did not carry one chunk's way back, in order`).toBeDefined();
      expect(r.status, `seed ${seed}: the Undo was answered otherwise than the story says`).toBe(expectedStatusOf(r.ids!));
      if (opts.age) expect(Number(r.age), `seed ${seed}: the aged Undo did not carry its age`).toBeGreaterThanOrEqual(AGED_MS);
    }
    expect(otherRecords.length, `seed ${seed}: the second device's turn happened ${otherRecords.length} times`).toBe(opts.age ? 1 : 0);
    const offers = toasts.filter((t) => t.opts?.actionKey === "z");
    if (opts.undoBefore) {
      expect(offers, `seed ${seed}: an offer was shown to a press that came before it`).toHaveLength(0);
    } else {
      expect(offers, `seed ${seed}: the offer did not reach the screen`).toHaveLength(1);
      expect(offers[0]!.message, `seed ${seed}: the offer did not carry the press's sentence`).toBe(sentence);
    }
    await pump(() => toasts.some((t) => t.message === report), "the Undo's report");
    /* The remaining offer: this act was taken, so a later press finds nothing to take back. */
    let remains = true;
    await act(async () => { remains = dispatchRef.current!.runArmedUndo(); });
    expect(remains, `seed ${seed}: an Undo offer still stands after it was taken`).toBe(false);
    expect(toasts.at(-1)?.message, `seed ${seed}: the late press did not say so`).toBe(translate("shortcuts.nothingToUndo"));
    /* The state each holds: database and mirror letter by letter, the counts. A letter the aged Undo
       skipped (the second device read it after the press) keeps that newer decision. */
    const expectReadFor = (id: string): boolean =>
      arrivalIds.includes(id) ? false : opts.age && flipped.has(id) && secondIds.has(id) ? true : !seedUnread.get(id)!;
    const held = (await db.select().from(messageRows)).filter((m) => m.accountId === session.accountId);
    expect(held.length, `seed ${seed}: the account does not hold the run`).toBe(TOTAL + arrivalIds.length - (victim === null ? 0 : 1));
    for (const l of letters) {
      const row = held.find((m) => m.id === l.id);
      if (l.id === victim) { expect(row, `seed ${seed}: the erased letter still stands`).toBeUndefined(); continue; }
      expect(row, `seed ${seed}: a letter vanished`).toBeDefined();
      expect(row!.unread, `seed ${seed}: a letter is not in the state the story ends at`).toBe(!expectReadFor(l.id));
    }
    for (const id of arrivalIds) {
      const row = held.find((m) => m.id === id);
      expect(row, `seed ${seed}: an arrival vanished`).toBeDefined();
      expect(row!.unread, `seed ${seed}: an arrival did not stay as it arrived`).toBe(true);
    }
    const kept = letters.filter((l) => l.id !== victim).map((l) => l.id).concat(arrivalIds);
    const mirrorAgrees = () => kept.every((id) => mirrorUnread().get(id) === !expectReadFor(id));
    /* The Undo's shadow stands until three drains prove the mirror is the truth anyway: a letter the
       second device read diverged from the way back's prediction. Pull until it agrees. */
    for (let i = 0; i < 8 && !mirrorAgrees(); i++) { await pull(); await drain(20); }
    const mir = mirrorUnread();
    for (const id of kept) expect(mir.get(id), `seed ${seed}: the mirror disagrees about a letter (${id})`).toBe(!expectReadFor(id));
    const wantUnread = kept.filter((id) => !expectReadFor(id)).length;
    expect(held.filter((m) => m.unread).length, `seed ${seed}: the unread count disagrees`).toBe(wantUnread);
    let mirUnread = 0; for (const id of kept) if (mir.get(id)) mirUnread += 1;
    expect(mirUnread, `seed ${seed}: the mirror's unread count disagrees`).toBe(wantUnread);
    step("the end compared: every id, its state, the inverses, the wording, the counts, the offer");
  } catch (err) {
    throw new Error([`seed ${seed}`, ...steps, String(err instanceof Error ? err.message : err)].join("\n"));
  }
}