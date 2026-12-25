import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "../packages/db/test/_maintenance-role-fixture.js";
import { IDBFactory } from "fake-indexeddb";
import {
  bindDb, drafts, mailboxes, mailboxCredentials, recordImportAsk, REMOVED_MAILBOX_SEND_SENTENCE, sessions,
} from "@trafficflow/db";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { apiRoutes, createApp, type ApiDeps } from "@trafficflow/api";
import { runScheduledSendPass, SEND_STALE_AFTER_MS } from "@trafficflow/services";
import { HttpAdapter, IndexedDbMirrorStore, OhmailEngine, type FetchLike } from "@ohmail/client-engine";
import type { EngineDraft, EngineMutation } from "@ohmail/wire";
import { FIXED_NOW, makeDeps, seedMailbox, seedSession, type TestClock } from "../packages/api/test/helpers.js";

/**
 * A mailbox taken away and connected again must not rearm old work. One account, two mailboxes:
 * "cedar" is removed — the ordinary removal, no request to erase — and later connected again
 * through the real update route; "birch" is the control, with a distinct appointment of its own.
 * The order of the fourteen steps is drawn from the seed: what the server has accepted and what
 * each device was shown decide what is possible at every step, and the end is judged from the
 * server's own answers, recorded per device. A failure names the seed and the numbered steps.
 *
 * Four stories per seed: reconnecting does not revive the removed appointment; an offline
 * device's old answer does not restore the old send key; a claim the sender already won is
 * settled by the sender, not by the removal; and the sibling sends once and keeps its own work.
 * Real engine, real routes, real scheduled-send pass, a counted outgoing transport, and a real
 * Postgres under it all — the removal's close is transactional code, and PGlite green means
 * nothing there.
 */
const PG_UP = await realPgAvailable();
const owned = makeOwnedDb(PG_TEST_URL);
const db = owned.db;
const app = createApp(apiRoutes);

/** Numbers from a seed (mulberry) — the drawn story's only chance. */
const numbers = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const range = (spec: string): number[] => {
  const [first, last] = spec.split("-").map(Number);
  return Array.from({ length: last! - first! + 1 }, (_, i) => first! + i);
};
const seeds = process.env.STORY_SEEDS ? range(process.env.STORY_SEEDS) : [13, 14];

const IMAP = { host: "imap.example", port: 993, secure: true, user: "cedar-user", pass: "cedar-imap-password" };
const FIFTEEN_MIN = 15 * 60_000;

let deps!: ApiDeps;
let clock!: TestClock;

type Kind = "revive" | "old-answer" | "claim" | "sibling";
const CASES: Array<[Kind, string]> = [
  ["revive", "reconnecting does not revive a removed appointment"],
  ["old-answer", "an offline device's old answer does not restore the old send key"],
  ["claim", "a claim that won is settled by the sender"],
  ["sibling", "the sibling mailbox sends once and keeps its own work"],
];

interface Dev { name: string; offline: boolean; log: string[] }
interface Rig { engine: OhmailEngine; store: IndexedDbMirrorStore }

async function story(seed: number, kind: Kind): Promise<void> {
  const rng = numbers(seed);
  const steps: string[] = [];
  const delivered: Array<{ mailboxId: string; text: string }> = [];
  const s = await seedSession(db, {
    now: clock.now(), lastTwofaAt: clock.now(), accessExpiresAt: new Date(clock.now().getTime() + 90 * 86_400_000),
  });
  const cedar = await seedMailbox(db, { accountId: s.accountId, address: `cedar-${seed}@lichtgrat.example` });
  const birch = await seedMailbox(db, { accountId: s.accountId, address: `birch-${seed}@lichtgrat.example` });

  const desk: Dev = { name: "the desk", offline: false, log: [] };
  const other: Dev = { name: "the other device", offline: false, log: [] };
  const ask = async (who: Dev, method: string, url: string, body?: unknown): Promise<number> => {
    if (who.offline) throw new TypeError("fetch failed");
    const headers: Record<string, string> = { authorization: `Bearer ${s.token}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await app.handle(new Request(new URL(url, "http://localhost").toString(), {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }), { ...deps, session: null, idempotency: null });
    who.log.push(`${method} ${url} answered ${res.status}`);
    await res.clone().json().catch(() => null);
    return res.status;
  };
  const line: FetchLike = async (url, init) => {
    if (desk.offline) throw new TypeError("fetch failed");
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${s.token}`);
    const res = await app.handle(new Request(url, { ...init, headers }), { ...deps, session: null, idempotency: null });
    desk.log.push(`${init?.method ?? "GET"} ${url.split("localhost")[1] ?? url} answered ${res.status}`);
    return res;
  };
  const factory = new IDBFactory();
  const open = async (): Promise<Rig> => {
    const store = new IndexedDbMirrorStore({ owner: s.accountId, factory });
    const engine = new OhmailEngine({
      adapter: new HttpAdapter({ baseUrl: "http://localhost", fetch: line }), store,
      now: () => clock.now(), outboxAutoReplay: false,
    });
    await engine.start().catch(() => undefined);
    return { engine, store };
  };
  let rig: Rig | null = await open();

  const S = {
    words: "the words of the morning", draftA: null as string | null, draftB: "" as string,
    scheduledA: false, frozen: false, removed: false, reconnected: false, newAppt: false,
    replayed: false, replayStatus: 0, away: false,
    captured: null as { url: string; body: unknown } | null,
    oldKey: null as string | null, askAtRemoval: false,
    deliveredAtRemoval: 0, passes: 0,
  };
  const wordsB = "the sibling's own words, kept";
  const draftOf = new Map<string, string>();
  const save = async (mailboxId: string, subject: string, body: string): Promise<string> => {
    const mutation: EngineMutation = {
      kind: "draft_save", draftId: draftOf.get(mailboxId) ?? null, mailboxId, subject, body,
      to: [{ name: null, address: "you@example.com" }], cc: [], bcc: [],
    };
    const r = await rig!.engine.mutate(mutation, { key: randomUUID() });
    if (r.status !== "confirmed") throw new Error(`the draft save was refused: ${r.status} ${r.error?.code ?? ""}`);
    draftOf.set(mailboxId, r.entityId!);
    return r.entityId!;
  };
  const rowOf = async (id: string) => (await db.select().from(drafts).where(eq(drafts.id, id)))[0]!;
  const boxOf = async (id: string) => (await db.select().from(mailboxes).where(eq(mailboxes.id, id)))[0]!;
  const credsOf = async (id: string) =>
    (await db.select().from(mailboxCredentials).where(eq(mailboxCredentials.mailboxId, id))).length;
  const cedarSends = () => delivered.filter((d) => d.mailboxId === cedar).length;
  const birchSends = () => delivered.filter((d) => d.mailboxId === birch).length;
  const stepUp = () => db.update(sessions).set({ lastTwofaAt: clock.now() }).where(eq(sessions.id, s.sessionId));

  // The control and the old press exist before the story starts: the sibling's own appointment,
  // and an ask of Import settings on cedar — removal clears the ask, reconnect must not restore it.
  S.draftB = await save(birch, "the sibling's letter", wordsB);
  expect(await ask(desk, "POST", `/drafts/${S.draftB}/schedule`,
    { sendAt: new Date(clock.now().getTime() + 12 * 60_000).toISOString() })).toBe(200);
  expect(await recordImportAsk(db, {
    accountId: s.accountId, mailboxId: cedar, fingerprint: "the settings copy of the day", now: clock.now(),
  })).toBe(true);

  const doWords = async (): Promise<void> => {
    S.words = S.words === "the words of the morning" ? "the words of the evening" : "the words of the morning";
    S.draftA = await save(cedar, "the appointment", S.words);
  };
  const doSchedule = async (): Promise<void> => {
    const when = new Date(clock.now().getTime() + 12 * 60_000).toISOString();
    const url = `/drafts/${S.draftA}/schedule`;
    expect(await ask(desk, "POST", url, { sendAt: when }), "the schedule route accepts the appointment").toBe(200);
    S.scheduledA = true;
    S.frozen = true;
    S.captured = { url, body: { sendAt: when } };
    S.oldKey = (await rowOf(S.draftA)).sendKey;
  };
  const doDue = async (): Promise<void> => { clock.advance(FIFTEEN_MIN); };
  const doPass = async (stallCedar: boolean): Promise<void> => {
    const res = await runScheduledSendPass(bindDb(db, { account: null }), {
      now: () => clock.now(), mailboxIds: [cedar, birch],
      openSendAdapter: async (mailboxId: string) => ({
        async send(msg) {
          delivered.push({ mailboxId, text: msg.text ?? "" });
          if (stallCedar && mailboxId === cedar) throw new Error("the envelope went out, no answer came back");
          return { providerMessageId: msg.messageId ?? randomUUID() };
        },
        async messageInSent() {
          if (stallCedar && mailboxId === cedar) throw new Error("the Sent probe cannot reach the folder");
          return true;
        },
        async close() { /* nothing is open */ },
      }),
    });
    S.passes += 1;
    steps.push(`pass ${S.passes}${stallCedar ? " (stalls cedar)" : ""}: claimed ${res.claimed} sent ${res.sent}`
      + ` unverified ${res.unverified} failed ${res.failed} deferred ${res.deferred}`);
  };
  const doRemove = async (): Promise<void> => {
    await stepUp();
    const who = desk.offline ? other : desk;
    expect(await ask(who, "DELETE", `/mailboxes/${cedar}`), `the removal on ${who.name} is answered 204`).toBe(204);
    S.deliveredAtRemoval = cedarSends();
    S.askAtRemoval = true;
    S.removed = true;
  };
  const doReconnect = async (): Promise<void> => {
    await stepUp();
    expect(await ask(desk, "PATCH", `/mailboxes/${cedar}`, { status: "connected", imap: IMAP }),
      "the update route connects the removed mailbox again").toBe(200);
    S.reconnected = true;
  };
  const doNewAppt = async (): Promise<void> => {
    expect(await ask(desk, "POST", `/drafts/${S.draftA}/schedule`,
      { sendAt: new Date(clock.now().getTime() + 12 * 60_000).toISOString() }),
    "a deliberate new appointment is accepted after the reconnect").toBe(200);
    S.newAppt = true;
    S.frozen = true;
  };
  const doOffline = async (): Promise<void> => { desk.offline = true; };
  const doOnline = async (): Promise<void> => { desk.offline = false; };
  const doReplay = async (): Promise<void> => {
    desk.offline = false;
    S.replayStatus = await ask(desk, "POST", S.captured!.url, S.captured!.body);
    S.replayed = true;
  };
  const doAway = async (): Promise<void> => {
    rig!.engine.dispose(); rig!.store.close(); rig = null; S.away = true;
  };
  const doBack = async (): Promise<void> => { rig = await open(); S.away = false; await doPull(); };
  const doPull = async (): Promise<void> => { await rig!.engine.syncOnce().catch(() => undefined); };
  const doRestartPull = async (): Promise<void> => {
    if (rig !== null) { rig.engine.dispose(); rig.store.close(); }
    rig = await open(); S.away = false; await doPull();
  };

  const pool: Array<{ name: string; ok: () => boolean; fn: () => Promise<void> }> = [
    { name: "write words on the cedar draft", ok: () => !S.removed && !S.frozen && !desk.offline && !S.away, fn: doWords },
    { name: "put an appointment on the cedar draft", ok: () => S.draftA !== null && !S.scheduledA && !S.removed && !desk.offline, fn: doSchedule },
    { name: "the clock reaches due", ok: () => S.scheduledA, fn: doDue },
    { name: "the worker pass runs", ok: () => kind !== "claim" && kind !== "sibling" && !S.scheduledA, fn: () => doPass(false) },
    { name: "remove the cedar mailbox", ok: () => !S.removed && kind !== "claim" && (kind === "old-answer" ? S.offline && S.scheduledA : kind === "revive" ? S.scheduledA : true), fn: doRemove },
    { name: "reconnect the cedar mailbox", ok: () => S.removed && !S.reconnected && !desk.offline && kind === "revive", fn: doReconnect },
    { name: "put a new appointment on the cedar draft", ok: () => S.reconnected && !S.newAppt && !desk.offline && kind === "revive", fn: doNewAppt },
    { name: "the desk device goes away", ok: () => !S.away, fn: doAway },
    { name: "the desk device comes back", ok: () => S.away, fn: doBack },
    { name: "the desk goes offline", ok: () => !desk.offline, fn: doOffline },
    { name: "the desk comes back online", ok: () => desk.offline, fn: doOnline },
    { name: "the desk replays its old request", ok: () => desk.offline && S.captured !== null && S.removed && !S.replayed && kind === "old-answer", fn: doReplay },
    { name: "restart the desk and pull", ok: () => !S.away && !desk.offline, fn: doRestartPull },
    { name: "pull", ok: () => !S.away && !desk.offline, fn: doPull },
  ];
  try {
    for (let i = 0; i < 14; i += 1) {
    clock.advance(1000);
    const now = pool.filter((a) => a.ok());
    if (now.length === 0) break;
    const pick = now[Math.floor(rng() * now.length)]!;
    steps.push(pick.name);
    await pick.fn();
  }
  const force = async (label: string, fn: () => Promise<void>): Promise<void> => {
    steps.push(`forced — ${label}`);
    await fn();
  };
  if (S.away) await force("the desk comes back", doBack);
  if (desk.offline) await force("the desk comes back online", doOnline);
  if (kind === "revive") {
    if (S.draftA === null) await force("words on the cedar draft", doWords);
    if (!S.scheduledA) await force("the appointment", doSchedule);
    if (!S.removed) await force("the removal", doRemove);
    if (!S.reconnected) await force("the reconnect", doReconnect);
    if (S.newAppt) {
      await force("the clock past the new appointment", doDue);
      await force("the worker pass", () => doPass(false));
    }
    await force("restart and pull", doRestartPull);
  } else if (kind === "old-answer") {
    if (!S.scheduledA) {
      if (desk.offline) await force("the desk comes back online", doOnline);
      if (S.draftA === null) await force("words on the cedar draft", doWords);
      await force("the appointment, answered", doSchedule);
    }
    if (!desk.offline) await force("the desk goes offline", doOffline);
    if (!S.removed) await force("the removal while the desk is offline", doRemove);
    if (!S.replayed) await force("the desk replays its old request", doReplay);
    await force("the clock reaches due", doDue);
    await force("the worker pass", () => doPass(false));
    await force("pull", doPull);
  } else if (kind === "claim") {
    if (S.draftA === null) await force("words on the cedar draft", doWords);
    if (!S.scheduledA) await force("the appointment", doSchedule);
    await force("the clock reaches due", doDue);
    await force("the worker pass claims and stalls", () => doPass(true));
    if (!S.removed) await force("the removal", doRemove);
    clock.advance(SEND_STALE_AFTER_MS + 60_000);
    steps.push("forced — time past the stale mark");
    await force("the recovery pass settles the claim", () => doPass(false));
  } else {
    if (!S.removed) {
      if (S.draftA === null) await force("words on the cedar draft", doWords);
      if (!S.scheduledA) await force("the appointment", doSchedule);
      await force("the removal", doRemove);
    }
    await force("the clock reaches due", doDue);
    await force("the worker pass", () => doPass(false));
  }

    // ── THE VERDICT, FROM THE SERVER'S OWN ROWS AND THE RECORDED ANSWERS ─────────────────
    const rowA = S.draftA === null ? null : await rowOf(S.draftA);
    const rowB = await rowOf(S.draftB);
    const boxA = await boxOf(cedar);
    const boxB = await boxOf(birch);
    const afterRemoval = cedarSends() - S.deliveredAtRemoval;
    expect(boxA.status, "the removal stands, and a reconnect is the only thing that lifts it")
      .toBe(S.reconnected ? "connected" : "disabled");
    expect(boxA.disabledReason, "a removal is not a handover").toBeNull();
    if (S.askAtRemoval) {
      expect(boxA.profileImportAskFingerprint, "the old profile-import request does not come back").toBeNull();
      expect(boxA.profileImportAskAt).toBeNull();
    }
    // The sibling: unchanged except for its own expected send.
    expect(["scheduled", "sent"]).toContain(rowB.status);
    expect(rowB.body, "the sibling keeps its own words").toBe(wordsB);
    expect(rowB.subject).toBe("the sibling's letter");
    if (rowB.status === "sent") {
      expect(birchSends(), "the sibling sends once").toBe(1);
      expect(delivered.find((d) => d.mailboxId === birch)!.text).toContain(wordsB);
    } else {
      expect(rowB.sendKey, "the sibling's own appointment stands").not.toBeNull();
      expect(rowB.sendError).toBeNull();
    }
    if (kind === "revive") {
      expect(boxA.status, "reconnect through the update route").toBe("connected");
      expect(await credsOf(cedar), "reconnect re-establishes what removal took").toBe(1);
      expect(S.reconnected).toBe(true);
      if (S.newAppt) {
        expect(rowA!.status, "the deliberate new appointment may send once").toBe("sent");
        expect(afterRemoval, "one send, the new appointment's").toBe(1);
      } else {
        expect(rowA!.status, "the removed appointment stays a draft").toBe("draft");
        expect(rowA!.sendAt).toBeNull();
        expect(rowA!.sendKey, `the old key ${S.oldKey} does not stand again`).toBeNull();
        expect(rowA!.sendError, "the removal sentence stays").toBe(REMOVED_MAILBOX_SEND_SENTENCE);
        expect(afterRemoval, "nothing of the removed appointment goes out").toBe(0);
      }
      expect(rowA!.body, "the draft words are kept").toBe(S.words);
      const seen = rig!.engine.read().get<EngineDraft>("draft", S.draftA!);
      expect(seen, "the mirror holds the draft after the pull").toBeDefined();
      expect(seen!.status, "the device is not shown a revived appointment").toBe(S.newAppt ? "sent" : "draft");
      expect(seen!.sendAt ?? null, "the device is shown no appointment time").toBeNull();
    } else if (kind === "old-answer") {
      expect(S.replayed, "the old request was replayed").toBe(true);
      expect(rowA!.status, "the replay does not put the appointment back").toBe("draft");
      expect(rowA!.sendAt).toBeNull();
      expect(rowA!.sendKey, `the old key ${S.oldKey} is not restored by the replay (answered ${S.replayStatus})`).toBeNull();
      expect(rowA!.sendError, "the removal sentence stays").toBe(REMOVED_MAILBOX_SEND_SENTENCE);
      expect(afterRemoval, "the due appointment does not go out").toBe(0);
      expect(await credsOf(cedar), "no reconnect happened here; the credentials stay gone").toBe(0);
      const seen = rig!.engine.read().get<EngineDraft>("draft", S.draftA!);
      expect(seen, "the mirror holds the draft after the pull").toBeDefined();
      expect(seen!.status, "the device is not shown a revived appointment").toBe("draft");
      expect(seen!.sendAt ?? null).toBeNull();
    } else if (kind === "claim") {
      expect(rowA!.status, "the sender settled the won claim").toBe("sent");
      expect(rowA!.sendKey).toBeNull();
      expect(rowA!.sendAt).toBeNull();
      expect(rowA!.sendError, "the sender's ending, never the removal's sentence").not.toBe(REMOVED_MAILBOX_SEND_SENTENCE);
      expect(cedarSends(), "one outgoing call — the claim's own, made while the mailbox stood").toBe(1);
      expect(S.deliveredAtRemoval, "the delivery predates the removal").toBe(1);
      expect(afterRemoval, "removal and recovery caused no second send").toBe(0);
      expect(delivered.find((d) => d.mailboxId === cedar)!.text).toContain(S.words);
      expect(rowA!.body, "the claim carried the words as written").toBe(S.words);
    } else {
      if (rowA !== null) {
        if (S.scheduledA) {
          expect(rowA.status, "the removed mailbox's appointment stays closed").toBe("draft");
          expect(rowA.sendKey).toBeNull();
          expect(rowA.sendAt).toBeNull();
          expect(rowA.sendError, "the removal sentence stays").toBe(REMOVED_MAILBOX_SEND_SENTENCE);
        } else {
          expect(rowA.sendError, "an appointment nobody made gets no failure sentence").toBeNull();
        }
        expect(rowA.body, "the draft words are kept").toBe(S.words);
      }
      expect(afterRemoval, "nothing of the removed mailbox goes out").toBe(0);
    }
  } catch (err) {
    throw new Error(
      `seed ${seed}, ${kind}: ${(err as Error).message}\nsteps:\n${steps.map((x, i) => `${i + 1}. ${x}`).join("\n")}`
      + `\ndesk was asked:\n${desk.log.join("\n")}\nother device was asked:\n${other.log.join("\n")}`,
      { cause: err },
    );
  }
}

beforeAll(async () => {
  if (!PG_UP) return;
  await runMigrations(PG_TEST_URL);
  ({ deps, clock } = await makeDeps(FIXED_NOW, {}, { db }));
}, 120_000);
afterAll(async () => { await owned.close(); });

describe.skipIf(!PG_UP)("a mailbox away and back does not rearm old work", () => {
  for (const seed of seeds) {
    for (const [kind, label] of CASES) {
      it(`${label}, seed ${seed}`, async () => { await story(seed, kind); }, 60_000);
    }
  }
});