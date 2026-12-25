import { randomUUID } from "node:crypto";
import type { EngineDraft, EngineMutation } from "@ohmail/wire";
import { IDBFactory } from "fake-indexeddb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drafts, outboundSends } from "@trafficflow/db";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { MIGRATED_DB_SETUP_BUDGET_MS, PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { apiRoutes, createApp, type ApiDeps } from "@trafficflow/api";
import { HttpAdapter, IndexedDbMirrorStore, OhmailEngine, type FetchLike } from "@ohmail/client-engine";
import { FIXED_NOW, makeDeps, seedMailbox, seedSession, seedSessionFor } from "../packages/api/test/helpers.js";

/**
 * Two real devices on one account, one draft between them. Both write, one cuts its line before its next save,
 * engines are disposed and reopened over their own database, and one device sends or throws the letter away
 * while the other still holds words. The order is drawn from a fixed seed over a real Postgres, the real
 * engine and the real drafts routes. The rule at the end: the last words a device holds are in a draft on the
 * account, were sent, stand in a record that can bring them back, or were acknowledged and the letter then
 * moved on without them; an older base never stands over an acknowledged newer revision; nothing waits or is
 * abandoned without its words being accounted for.
 */
const app = createApp(apiRoutes);
let owned: OwnedDb;

type Save = Extract<EngineMutation, { kind: "draft_save" }>;
type Send = Extract<EngineMutation, { kind: "mail_send" }>;
type Drop = Extract<EngineMutation, { kind: "draft_discard" }>;

/** Numbers from a seed (mulberry). */
const numbers = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const bodyOf = (m: EngineMutation): string => (m.kind === "draft_save" || m.kind === "mail_send" ? m.body : "");

type Device = {
  name: string;
  token: string;
  factory: IDBFactory;
  cut: { offline: boolean; lose?: boolean };
  engine: OhmailEngine;
  store: IndexedDbMirrorStore;
  key: string;
  row: { id: string; base: string | null } | null;
  words: string;
  next: number;
  writes: number;
  wrote: number;
  told: number;
  choice: "send" | "discard" | null;
  lastIssue: { mutation: Save; body: string; base: string | null; rowId: string } | null;
  updates: Map<string, string>;
  kept: Set<string>;
  statuses: string[];
};

type Kind = "type" | "resave" | "cut" | "lose" | "reconnect" | "flush" | "sync" | "restart";
type Act = { kind: Kind; on: Device; label: string; run: () => Promise<void> };
type Ack = { device: string; rowId: string; body: string };

/**
 * MORE DRAWN ORDERS, asked for as `TWO_DEVICES_SEEDS=<first>:<count>` (first from 100000 up). They also draw a save
 * that arrives and whose answer is lost, which the fixed ones above never do.
 */
const MORE_FROM = 100_000;
const [moreFirst = 0, moreCount = 0] = (process.env.TWO_DEVICES_SEEDS ?? "").split(":").map(Number);
const more: [number, "send" | "discard"][] = moreFirst >= MORE_FROM
  ? Array.from({ length: moreCount }, (_, i) => [moreFirst + i, (moreFirst + i) % 2 === 0 ? "send" : "discard"]) : [];
const unfit: number[] = [];

describe.skipIf(!(await realPgAvailable()))("two writing devices", () => {
  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    owned = makeOwnedDb(PG_TEST_URL);
  }, MIGRATED_DB_SETUP_BUDGET_MS);
  afterAll(async () => { await owned?.close(); });

  it.each<[number, "send" | "discard"]>([
    [17, "send"], [18, "discard"], [3, "send"], [1007, "send"], [1042, "discard"], [2008, "discard"], [1017, "send"],
    [3047, "send"], ...more,
  ])(
    "two writing devices keep every unsent last version, seed %i",
    async (seed, terminal) => {
      try { await story(seed, terminal); } catch (error) {
        // A drawn order that never came to two writers, a cut and a reopen says nothing either way.
        if (seed >= MORE_FROM && error instanceof Error && error.message.startsWith("harness:")) { unfit.push(seed); return; }
        throw error;
      }
    },
    120_000,
  );
  it("the drawn orders mostly came to two writers, a cut and a reopen", () => { expect(unfit.length).toBeLessThanOrEqual(more.length / 2); });

  const story = async (seed: number, terminal: "send" | "discard"): Promise<void> => {
      const delivered: string[] = [];
      const { db, deps, clock } = await makeDeps(FIXED_NOW, {}, {
        db: owned.db,
        sendAdapter: (async () => ({
          async send(m: { text?: string; messageId?: string }) { delivered.push(m.text ?? ""); return { providerMessageId: m.messageId ?? randomUUID() }; },
          async messageInSent() { return false; },
          async close() { /* nothing is open */ },
        })) as never,
      });
      const s = await seedSession(db, { now: clock.now(), accessExpiresAt: new Date(clock.now().getTime() + 90 * 86_400_000) });
      const second = await seedSessionFor(db, { accountId: s.accountId, userId: s.userId, now: clock.now() });
      const mailboxId = await seedMailbox(db, { accountId: s.accountId, folders: ["INBOX"].map((folder) => ({ folder })) });

      const ask = (token: string): FetchLike => async (url, init) => {
        const headers = new Headers(init?.headers as HeadersInit | undefined);
        headers.set("authorization", `Bearer ${token}`);
        return app.handle(new Request(url, { ...init, headers }), { ...(deps as ApiDeps), session: null, idempotency: null });
      };
      const build = (name: string, token: string, cut: { offline: boolean; lose?: boolean }, factory: IDBFactory) => {
        const store = new IndexedDbMirrorStore({ owner: s.accountId, factory });
        const line: FetchLike = async (url, init) => {
          if (cut.offline) throw new TypeError("fetch failed");
          const res = await ask(token)(url, init);
          // The server's own yes to this device, in the order it was given.
          if (res.ok && (init?.method === "POST" || init?.method === "PUT") && /\/drafts(\/[0-9a-f-]+)?$/.test(String(url))) {
            const row = (await res.clone().json()) as { id: string; body: string | null };
            acks.push({ device: name, rowId: row.id, body: row.body ?? "" });
            // The save arrived; its answer never did.
            if (cut.lose === true) throw new TypeError("fetch failed");
          }
          return res;
        };
        const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "http://localhost", fetch: line }), store, now: () => clock.now(), outboxAutoReplay: false });
        return { engine, store };
      };
      const mk = (name: string, token: string, next: number): Device => {
        const cut: { offline: boolean; lose?: boolean } = { offline: false };
        const factory = new IDBFactory();
        const { engine, store } = build(name, token, cut, factory);
        return {
          name, token, factory, cut, engine, store, key: randomUUID(), row: null, words: "", next,
          writes: 0, wrote: 0, told: 0, choice: null, lastIssue: null, updates: new Map(), kept: new Set(), statuses: [],
        };
      };
      const first = mk("A", s.token, 2);
      const other = mk("B", second.token, 1);
      const devices = [first, other];

      const roll = numbers(seed);
      const steps: string[] = [];
      const acks: Ack[] = [];
      const observations: string[] = [];
      const wrong: string[] = [];
      let sendSaid = "";
      let sendBody = "";
      let sendRowId = "";
      let cuts = 0;
      let restarts = 0;

      const observe = async (): Promise<void> => {
        const rows = (await db.select().from(drafts)).filter((x) => x.accountId === s.accountId);
        observations.push(rows.map((x) => `${x.status}:${x.body ?? ""}`).sort().join(" | "));
      };
      const takeRow = (d: Device): void => {
        if (d.row === null) {
          const made = d.engine.createdDraftOf(d.key);
          if (made !== null) d.row = { id: made.id, base: made.revision };
        }
        for (const k of d.engine.keptAsNewDrafts()) {
          if (d.row === null || k.row === null || k.from !== d.row.id) continue;
          if (d.updates.has(k.key) || (k.restored === true && !d.kept.has(k.key))) d.row = { id: k.row, base: k.revision ?? null };
          d.kept.add(k.key);
        }
      };
      const hear = (d: Device): void => { for (const k of d.engine.keptAsNewDrafts()) d.kept.add(k.key); };
      const saveOn = async (d: Device): Promise<void> => {
        takeRow(d);
        const m: Save = {
          kind: "draft_save", draftId: d.row?.id ?? null, mailboxId, subject: "Plans", body: d.words, to: [{ name: null, address: "office@example.com" }], cc: [], bcc: [],
          ...(d.row?.base ? { ifContentRevision: d.row.base } : {}),
        };
        const k = d.row === null ? d.key : randomUUID();
        if (d.row !== null) d.updates.set(k, d.row.id);
        d.writes += 1;
        const r = await d.engine.mutate(m, { key: k });
        d.statuses.push(`${r.status}${r.error ? ` ${r.error.code}` : ""}`);
        if (r.status === "confirmed" && r.entityId) {
          d.row = { id: r.entityId, base: r.revision ?? null };
        } else if (r.status === "rolled_back" && d.row !== null && (r.error?.code === "draft_changed" || r.error?.code === "draft_sent" || r.error?.code === "not_found")) {
          d.lastIssue = { mutation: m, body: d.words, base: d.row.base, rowId: d.row.id };
          d.told += 1;
          d.key = randomUUID();
          d.row = null;
          await saveOn(d);
        }
      };
      const typeWord = async (d: Device): Promise<void> => {
        const tok = `${d.name.toLowerCase()}-${d.next}`;
        d.next += 1;
        d.wrote += 1;
        d.words = `${d.words} ${tok}`;
        await saveOn(d);
      };
      const restart = async (d: Device): Promise<void> => {
        restarts += 1;
        const before = d.engine.pendingMutations().map((p) => p.mutation).filter((m): m is Save => m.kind === "draft_save").map((m) => m.body).sort();
        d.engine.dispose();
        d.store.close();
        d.updates.clear();
        const rebuilt = build(d.name, d.token, d.cut, d.factory);
        d.engine = rebuilt.engine;
        d.store = rebuilt.store;
        await d.engine.start().catch(() => undefined);
        const after = d.engine.pendingMutations().map((p) => p.mutation).filter((m): m is Save => m.kind === "draft_save").map((m) => m.body).sort();
        if (JSON.stringify(before) !== JSON.stringify(after)) {
          wrong.push(`${d.name} lost pending work over a reopen: ${JSON.stringify(before)} became ${JSON.stringify(after)}`);
        }
      };
      const legal = (): Act[] => {
        const acts: Act[] = [];
        for (const d of devices) {
          acts.push({ kind: "type", on: d, label: `type on ${d.name}`, run: () => typeWord(d) });
          acts.push({ kind: "resave", on: d, label: `resave ${d.name}`, run: async () => { d.wrote += 1; await saveOn(d); } });
          if (!d.cut.offline) acts.push({ kind: "cut", on: d, label: `cut ${d.name} and save`, run: async () => { d.cut.offline = true; cuts += 1; if (roll() < 0.5) await typeWord(d); else { d.wrote += 1; await saveOn(d); } } });
          if (seed >= MORE_FROM && !d.cut.offline) acts.push({ kind: "lose", on: d, label: `${d.name} saves and the answer is lost`, run: async () => { d.cut.lose = true; try { if (roll() < 0.5) await typeWord(d); else { d.wrote += 1; await saveOn(d); } } finally { d.cut.lose = false; } } });
          if (d.cut.offline) acts.push({ kind: "reconnect", on: d, label: `reconnect ${d.name}`, run: async () => { d.cut.offline = false; } });
          if (!d.cut.offline && d.engine.pendingMutations().length > 0) acts.push({ kind: "flush", on: d, label: `flush ${d.name}`, run: () => d.engine.flushPending() });
          if (!d.cut.offline) acts.push({ kind: "sync", on: d, label: `sync ${d.name}`, run: async () => { await d.engine.syncOnce().catch(() => undefined); } });
          acts.push({ kind: "restart", on: d, label: `restart ${d.name}`, run: () => restart(d) });
        }
        return acts;
      };
      // Both apps have read the account, as an app has before anybody writes in it. A writes the first words; B
      // synchronizes and opens the same draft at its actual revision.
      await first.engine.syncOnce();
      first.words = "Cedar first";
      await saveOn(first);
      await other.engine.syncOnce();
      const seen = other.engine.read().entries<EngineDraft>("draft").map((e) => e.entity).filter((x) => x.status === "draft");
      if (seen.length !== 1) throw new Error(`harness: seed ${seed} has ${seen.length} drafts at the open, not one`);
      const open = seen[0]!;
      if (open.contentRevision === undefined) throw new Error("harness: the opened draft has no contentRevision");
      other.row = { id: open.id, base: open.contentRevision };
      other.words = open.body ?? "";
      await observe();

      for (let slot = 1; slot <= 10; slot++) {
        clock.advance(500);
        let acts = legal();
        const needy = devices.filter((x) => x.wrote === 0);
        if (slot >= 6 && needy.length > 0) {
          const forced = acts.filter((a) => needy.includes(a.on) && (a.kind === "type" || a.kind === "resave" || a.kind === "cut"));
          if (forced.length > 0) acts = forced;
        } else if (slot >= 8 && cuts === 0) {
          acts = acts.filter((a) => a.kind === "cut");
        } else if (slot >= 8 && restarts === 0) {
          const waiting = acts.filter((a) => a.kind === "restart" && a.on.engine.pendingMutations().length > 0);
          acts = waiting.length > 0 ? waiting : acts.filter((a) => a.kind === "restart");
        }
        const act = acts[Math.floor(roll() * acts.length)]!;
        steps.push(act.label);
        await act.run();
        takeRow(act.on);
        hear(act.on);
        await observe();
      }

      if (first.wrote === 0 || other.wrote === 0) throw new Error(`harness: seed ${seed} had no writing from both devices`);
      if (cuts === 0) throw new Error(`harness: seed ${seed} had no cut`);
      if (restarts === 0) throw new Error(`harness: seed ${seed} had no reopen`);

      // The terminal: one device sends or throws the letter away, the other still holds words.
      const withRow = devices.filter((d) => d.row !== null);
      if (withRow.length === 0) throw new Error(`harness: seed ${seed} had no device holding a row at the terminal`);
      const chosen = withRow[Math.floor(roll() * withRow.length)]!;
      const row = chosen.row;
      if (row === null) throw new Error("harness: the row vanished before the terminal");
      if (chosen.cut.offline) { chosen.cut.offline = false; steps.push(`reconnect ${chosen.name} before the ${terminal}`); }
      if (terminal === "send") {
        steps.push(`send on ${chosen.name}`);
        await chosen.engine.syncOnce().catch(() => undefined);
        // Send and Send later use the editor's base, even after a sync.
        const revision = row.base;
        if (revision === null) throw new Error(`harness: the row to send has no revision on ${chosen.name}`);
        const m: Send = {
          kind: "mail_send", inReplyTo: null, mailboxId, subject: "Plans", body: chosen.words,
          to: [{ name: null, address: "office@example.com" }], draftId: row.id, ifContentRevision: revision,
        };
        const r = await chosen.engine.mutate(m, { key: randomUUID() });
        sendSaid = `${r.status}${r.error ? ` ${r.error.code}` : ""}`;
        sendBody = chosen.words;
        sendRowId = row.id;
        chosen.choice = "send";
      } else {
        steps.push(`discard on ${chosen.name}`);
        const m: Drop = { kind: "draft_discard", draftId: row.id };
        const r = await chosen.engine.mutate(m, { key: randomUUID() });
        sendSaid = `discard: ${r.status}${r.error ? ` ${r.error.code}` : ""}`;
        chosen.choice = "discard";
      }
      await observe();

      // After the terminal, the other device edits or replays an older version.
      const follower = chosen === first ? other : first;
      steps.push(`after the ${terminal}, on ${follower.name}`);
      if (follower.lastIssue !== null && roll() < 0.5) {
        steps.push(`replay an older version on ${follower.name}`);
        const li = follower.lastIssue;
        const r = await follower.engine.mutate({ ...li.mutation }, { key: randomUUID() });
        follower.statuses.push(`replay ${r.status}${r.error ? ` ${r.error.code}` : ""}`);
      } else {
        steps.push(`edit after the ${terminal} on ${follower.name}`);
        await typeWord(follower);
      }
      await observe();

      // End: reconnect both, flush, sync both, and give one more try to what the network gave up on.
      for (const d of devices) d.cut.offline = false;
      steps.push("endgame");
      for (let i = 0; i < 6; i++) {
        clock.advance(60_000);
        await first.engine.flushPending();
        await other.engine.flushPending();
        await first.engine.syncOnce().catch(() => undefined);
        await other.engine.syncOnce().catch(() => undefined);
        if (i === 2) for (const d of devices) for (const a of d.engine.abandoned()) if (a.retryable && a.error.code === "network") await d.engine.retryAbandoned(a.id);
        takeRow(first);
        hear(first);
        takeRow(other);
        hear(other);
      }
      await observe();

      const finalDrafts = (await db.select().from(drafts)).filter((x) => x.accountId === s.accountId);
      const finalOuts = (await db.select().from(outboundSends)).filter((x) => x.accountId === s.accountId);
      const live = finalDrafts.filter((x) => x.status === "draft").map((x) => x.body ?? "").sort();
      const liveBodies = new Set(live);
      const carried = (b: string): boolean => delivered.some((t) => t === b || t.startsWith(`${b}\n`));
      const heldInARecord = (b: string): boolean => devices.some((d) => d.engine.abandoned().some((a) => bodyOf(a.mutation) === b));
      const movedOn = (rowId: string, b: string): boolean => {
        const fin = finalDrafts.find((x) => x.id === rowId);
        if (fin === undefined || fin.status !== "draft") return true;
        return (fin.body ?? "") === b || (fin.body ?? "").startsWith(`${b} `);
      };

      // The last words each device holds: in a draft, sent, in a record, or acknowledged and moved on without.
      for (const d of devices) {
        if (d.choice === "discard") continue;
        const b = d.words;
        if (b === "") continue;
        const standing = liveBodies.has(b) || carried(b) || heldInARecord(b) || acks.some((a) => a.device === d.name && a.body === b && movedOn(a.rowId, b));
        if (!standing) wrong.push(`${d.name}'s last words "${b}" are in no draft, were not sent, and no record or acknowledgment holds them`);
      }

      // An older base never stands over an acknowledged newer revision: every draft's acknowledgments grow.
      for (const rowId of [...new Set(acks.map((a) => a.rowId))]) {
        const seq = acks.filter((a) => a.rowId === rowId);
        for (let i = 1; i < seq.length; i++) {
          const prev = seq[i - 1]!;
          const cur = seq[i]!;
          if (!(cur.body === prev.body || cur.body.startsWith(`${prev.body} `))) {
            wrong.push(`draft ${rowId} took "${cur.body}" over the acknowledged "${prev.body}"`);
          }
        }
      }

      // A live draft stands at its last acknowledged words, or a word further on.
      for (const x of finalDrafts.filter((row) => row.status === "draft")) {
        const seq = acks.filter((a) => a.rowId === x.id);
        if (seq.length === 0) continue;
        const last = seq[seq.length - 1]!;
        const body = x.body ?? "";
        if (!(body === last.body || body.startsWith(`${last.body} `))) {
          wrong.push(`draft ${x.id} stands at "${body}" over the acknowledged "${last.body}"`);
        }
      }

      if (terminal === "send" && sendSaid === "rolled_back draft_changed") {
        // The other device wrote on: the person is told, nothing leaves, and the words stay in Drafts.
        if (delivered.length !== 0) wrong.push(`a refused send delivered ${delivered.length} times`);
        if (!liveBodies.has(sendBody) && ![...liveBodies].some((b) => b.startsWith(sendBody))) wrong.push(`the refused words "${sendBody}" are in no draft`);
      } else if (terminal === "send") {
        if (delivered.length !== 1) wrong.push(`the send delivered ${delivered.length} times, not once`);
        if (!carried(sendBody)) wrong.push(`the send did not carry the chosen words "${sendBody}" (said: ${sendSaid})`);
        const copy = finalDrafts.find((x) => x.id === sendRowId);
        if (copy !== undefined && copy.status === "draft") wrong.push("an acknowledged send leaves a second live copy of its own draft");
        if (finalDrafts.some((x) => x.status === "draft" && (x.body ?? "") === sendBody)) wrong.push("the words that were sent stand in Drafts as if they still wait");
        if (finalOuts.some((o) => o.status === "failed")) wrong.push("the send stands as failed on the account");
      }
      if (terminal === "discard" && delivered.length !== 0) wrong.push(`the discard seed delivered ${delivered.length} letter(s)`);

      // Nothing waits, and each app shows what the account holds.
      for (const d of devices) {
        const waits = d.engine.pendingMutations().map((p) => p.mutation.kind);
        if (waits.length > 0) wrong.push(`${d.name} still waits with ${waits.join(", ")}`);
        const shown = d.engine.read().entries<EngineDraft>("draft").map((e) => e.entity).filter((x) => x.status === "draft").map((x) => x.body ?? "").sort();
        if (JSON.stringify(shown) !== JSON.stringify(live)) wrong.push(`${d.name} shows ${JSON.stringify(shown)} and the account holds ${JSON.stringify(live)}`);
      }

      for (const d of devices) { d.engine.dispose(); d.store.close(); }
      const story = [
        `seed ${seed}, terminal ${terminal}`,
        `steps: ${steps.join(" -> ")}`,
        ...devices.map((d) => `${d.name}: words="${d.words}" row=${JSON.stringify(d.row)} writes=${d.writes} told=${d.told} choice=${d.choice ?? "-"} statuses=${d.statuses.join(",")}`),
        `sendSaid=${sendSaid || "-"} delivered=${JSON.stringify(delivered)}`,
        `account at the end: ${observations.at(-1) ?? ""}`,
      ].join("\n");
      if (wrong.length > 0) throw new Error(`seed ${seed} broke the rule:\n${story}\n${wrong.map((w) => `  - ${w}`).join("\n")}`);
      expect(wrong).toEqual([]);
  };
});