import { accountOfUser } from "@trafficflow/db";
import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  accounts, accountSettings, accountSyncState, changeLog, folderOps, folderState, mailboxFolders, mailboxes, messages,
  refreshTokens, rules, sessions, threads, users, ACCOUNT_THREAD_STRUCTURE_LOCK_CLASS, UNMETERED_ACCESS,
  bindDb, type EntitlementsPort, type Tx,
} from "@trafficflow/db";
import {
  credentials, invites, makeOwnedDb, pushSubscriptions, recoveryCodes, totpSecrets, webauthnCredentials, type OwnedDb,
} from "@trafficflow/db/cloud";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { createApp, apiRoutes, type ApiDeps } from "@trafficflow/api";
import {
  generateToken, hashToken, makeAuthService, makeTestAuthDeps, mintPairingToken, redeemDevicePair,
  FolderOpsService, MailService, SpyMailer, ThreadService, dbFor, reapStaleWebSessions, throttleKeysFor, type Db, type ServiceContext,
} from "@trafficflow/services";

/**
 * DELETE /account AGAINST EVERY SESSION WRITER THAT AUDITS. The erasure takes `accounts` first and
 * the sessions at step 7. Each writer below used to lock a session (or user) row and then audit,
 * which reads `accounts` FOR SHARE: a cycle, and Postgres killed one side (40P01). Every such
 * writer now opens its transaction on that account row (the fence), so it waits behind the
 * erasure's first statement and holds nothing the erasure needs. The erasure is paused on its own
 * thread-structure lock while holding the account row, the writer is seen waiting on that row, and
 * the pause ends at once or after the deadlock timeout. Each case asks: no deadlock victim, the
 * account erased, no auth row left from the race's address, and the writer's own answer.
 */

const PG_UP = await realPgAvailable();
const app = createApp(apiRoutes);
const owned: OwnedDb | null = PG_UP ? makeOwnedDb(PG_TEST_URL) : null;
const made: string[] = [];
const READINGS = process.env.FIX026_READINGS;

type Settled<T> = { ok: true; v: T } | { ok: false; e: unknown };
const settle = <T>(p: Promise<T>): Promise<Settled<T>> =>
  p.then((v) => ({ ok: true as const, v }), (e: unknown) => ({ ok: false as const, e }));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const db = (): Db => owned!.db as unknown as Db;

afterAll(async () => {
  if (!owned) return;
  for (const id of made) await owned.db.delete(accounts).where(eq(accounts.id, id)).catch(() => {});
  await owned.close();
});

/** How long a party waits on a lock before its server looks for a cycle; a pause that must outlast it. */
const DEADLOCK_TIMEOUT_MS = 200;
const PAST_THE_DEADLOCK_TIMEOUT_MS = 500;

/** A handle whose backends carry `app` as their application name, so each party can be watched. */
function named(app: string): OwnedDb {
  const u = new URL(PG_TEST_URL);
  u.searchParams.set("application_name", app);
  u.searchParams.set("deadlock_timeout", String(DEADLOCK_TIMEOUT_MS));
  return makeOwnedDb(u.toString());
}

/** Every transaction the handle opens reports how it ended: a 40P01 a caller swallows is still read. */
function watched(o: OwnedDb, ended: string[]): OwnedDb {
  const h = o.db as unknown as { transaction: (fn: unknown, ...rest: unknown[]) => Promise<unknown> };
  const inner = h.transaction;
  Object.defineProperty(h, "transaction", {
    configurable: true, writable: true,
    // Called on whatever handle asked: a view bound over this pool opens its transaction through
    // here too, and it must open as that view's, with its binding.
    value: function (this: unknown, fn: unknown, ...rest: unknown[]) {
      return inner.call(this, fn, ...rest).catch((e: unknown) => { ended.push(codeOf(e)); throw e; });
    },
  });
  return o;
}

/** The statement a backend named `waiter` is blocked on, when a backend named `holder` blocks it; `null`
 *  after `ms`, or once `over` has settled and nobody is left to wait. */
async function blockedOn(waiter: string, holder: string, ms: number, over?: Promise<unknown>): Promise<string | null> {
  const end = Date.now() + ms;
  let settled = false;
  void over?.then(() => { settled = true; });
  while (Date.now() < end && !settled) {
    const rows = await db().execute(sql`select w.query as q from pg_stat_activity w
      where w.datname = current_database() and w.application_name = ${waiter} and w.wait_event_type = 'Lock'
        and exists (select 1 from pg_stat_activity h
          where h.application_name = ${holder} and h.pid = any(pg_blocking_pids(w.pid)))`);
    const q = (rows as unknown as Array<{ q: string }>)[0]?.q;
    if (q !== undefined) return q;
    await sleep(20);
  }
  return null;
}

/** The lock a waiting statement asks for, in words, so a reading names the lock and not "a lock". */
function lockOf(q: string | null): string {
  if (q === null) return "never";
  if (/from "accounts".*for share/is.test(q)) return "accounts FOR SHARE";
  if (/^\s*update "accounts"/i.test(q)) return "UPDATE accounts";
  if (/from "sessions".*for update/is.test(q)) return "sessions FOR UPDATE";
  if (/^\s*update "refresh_tokens"/i.test(q)) return "UPDATE refresh_tokens";
  if (/^\s*delete from "users"/i.test(q)) return "DELETE users";
  if (/^\s*delete from "auth_events"/i.test(q)) return "DELETE auth_events";
  if (/^\s*delete from "login_tokens"/i.test(q)) return "DELETE login_tokens";
  if (/^\s*update "invites"/i.test(q)) return "UPDATE invites";
  // A row keyed to a user, whose key check asks for the user row the erasure holds.
  if (/^\s*insert into "(login_tokens|pairing_tokens|auth_events)"/i.test(q)) return "users FOR KEY SHARE";
  return q.replace(/\s+/g, " ").slice(0, 80);
}

async function deadlocks(): Promise<number> {
  const rows = await db().execute(sql`select deadlocks::int as n from pg_stat_database where datname = current_database()`);
  return (rows as unknown as Array<{ n: number }>)[0]?.n ?? -1;
}

/** Until the backends named so have left the server: what each counted is in its statistics by then. */
async function gone(...names: string[]): Promise<void> {
  const end = Date.now() + 5_000;
  while (Date.now() < end && await count(sql`select count(*)::int as n from pg_stat_activity
    where application_name in (${sql.join(names.map((n) => sql`${n}`), sql`, `)})`) > 0) await sleep(20);
}

const codeOf = (e: unknown): string => {
  const x = e as { code?: unknown; cause?: { code?: unknown }; message?: unknown };
  return String(x?.code ?? x?.cause?.code ?? x?.message ?? e);
};

interface Person { accountId: string; userId: string; eraser: string; eraserSession: string }
interface Family { sessionId: string; familyId: string; refresh: string }

/** The race's own client address, so the auth rows it leaves behind can be counted. */
let scenarioIp = "10.26.0.1";

async function person(): Promise<Person> {
  const [a] = await db().insert(accounts).values({ name: "fix026" }).returning();
  made.push(a!.id);
  const [u] = await db().insert(users).values({ accountId: a!.id, email: `fix026-${randomUUID().slice(0, 8)}@erase.test` }).returning();
  const p = { accountId: a!.id, userId: u!.id, eraser: "", eraserSession: "" };
  const s = await signedIn(p);
  return { ...p, eraser: s.token, eraserSession: s.sessionId };
}

/** A full browser session with a fresh second factor: what DELETE /account is pressed from. */
async function signedIn(p: { accountId: string; userId: string }): Promise<{ token: string; sessionId: string }> {
  const token = generateToken();
  const now = Date.now();
  const [s] = await db().insert(sessions).values({
    accountId: p.accountId, userId: p.userId, familyId: randomUUID(), accessTokenHash: hashToken(token),
    accessExpiresAt: new Date(now + 10 * 60_000), refreshExpiresAt: new Date(now + 30 * 86_400_000),
    lastTwofaAt: new Date(now),
  }).returning();
  return { token, sessionId: s!.id };
}

/** One more device-less session with a live refresh token. */
async function family(p: Person, twofaAt: Date | null = null): Promise<Family> {
  const refresh = generateToken();
  const familyId = randomUUID();
  const now = Date.now();
  const [s] = await db().insert(sessions).values({
    accountId: p.accountId, userId: p.userId, familyId, accessTokenHash: hashToken(generateToken()),
    accessExpiresAt: new Date(now + 10 * 60_000), refreshExpiresAt: new Date(now + 30 * 86_400_000),
    lastTwofaAt: twofaAt,
  }).returning();
  await db().insert(refreshTokens).values({
    accountId: p.accountId, userId: p.userId, sessionId: s!.id, familyId,
    tokenHash: hashToken(refresh), expiresAt: new Date(now + 30 * 86_400_000), createdAt: new Date(now - 60 * 60_000),
  });
  return { sessionId: s!.id, familyId, refresh };
}

const auth = () => makeAuthService(makeTestAuthDeps());
// A door before sign-in holds a handle bound to nothing; a call that carries a session, its account's.
const ctxOn = (handle: unknown, over: Partial<ServiceContext> = {}): ServiceContext => ({
  db: over.accountId === undefined ? bindDb(handle as Db, { account: null }) : dbFor(handle as Db, over.accountId),
  accountId: "", userId: null, sessionId: null, now: () => new Date(),
  requestId: `fix026-${randomUUID()}`, ip: scenarioIp, ...over,
});
const at = (msAgo: number) => ({ now: () => new Date(Date.now() - msAgo) });

/** A metered host's port: it records every release and answers `cancelled`. */
function port(releases: string[]): EntitlementsPort {
  return {
    async access() { return UNMETERED_ACCESS; },
    async accessOrFault() { return UNMETERED_ACCESS; },
    async spend() { return { verdict: "fault" } as never; },
    async release() { return "settled" as never; },
    async manageLink() { return null; },
    async releaseAccount(accountId: string) { releases.push(accountId); return "cancelled"; },
  } as unknown as EntitlementsPort;
}

function routeDeps(handle: unknown, releases: string[]): ApiDeps {
  const authDeps = makeTestAuthDeps({});
  return {
    // A request's own container, its handle minted bound to nothing as a host mints it.
    db: bindDb(handle as Db, { account: null }), now: () => new Date(), requestId: `fix026-${randomUUID()}`, session: null, idempotency: null,
    authConfig: authDeps.config, keyProvider: authDeps.keyProvider,
    services: { auth: makeAuthService(authDeps), entitlementsPort: port(releases) },
  } as unknown as ApiDeps;
}

const erase = (token: string, deps: ApiDeps): Promise<Response> => app.handle(new Request("http://localhost/account", {
  method: "DELETE", headers: { authorization: `Bearer ${token}` },
}), deps);

async function said(res: Response): Promise<string> {
  const b = await res.clone().json().catch(() => ({})) as { erased?: boolean; subscription?: string; error?: { code?: string } };
  return `${res.status} ${b.error?.code ?? (b.erased ? "erased" : "?")}${b.subscription ? ` ${b.subscription}` : ""}`;
}

async function count(q: ReturnType<typeof sql>): Promise<number> {
  return ((await db().execute(q)) as unknown as Array<{ n: number }>)[0]?.n ?? -1;
}

async function state(p: Person) {
  const [a] = await db().select({ erasedAt: accounts.erasedAt }).from(accounts).where(eq(accounts.id, p.accountId));
  return {
    erased: (a?.erasedAt ?? null) !== null,
    users: (await db().select({ id: users.id }).from(users).where(eq(users.accountId, p.accountId))).length,
    liveSessions: (await db().select({ id: sessions.id }).from(sessions)
      .where(and(eq(sessions.accountId, p.accountId), isNull(sessions.revokedAt)))).length,
    // Rows from the race's address that outlived the erasure: the person's IP with no account on it.
    anonymousRowsAfter: await count(sql`select count(*)::int as n from auth_events where ip = ${scenarioIp} and account_id is null`),
    ipRowsAfter: await count(sql`select count(*)::int as n from auth_events where ip = ${scenarioIp}`),
    // A late change row brings the account's counter row back with it.
    changeRows: await count(sql`select count(*)::int as n from change_log where account_id = ${p.accountId}`),
    counterRows: await count(sql`select count(*)::int as n from account_sync_state where account_id = ${p.accountId}`),
  };
}

type Order = "erasure waits last" | "writer waits last";
let lastDeadlocks = 0;
type Arm = (p: Person) => Promise<(handle: unknown) => Promise<unknown>>;

interface Reading {
  writer: string; order: Order; route: string; releases: number; writerAnswer: string; writerMessage: string | null;
  writerWaitedOn: string; erasureWaitedOn: string; deadlocks: number; victims: string[];
  /** The writer's transactions that met the stamp: the arm that met it answers, nothing falls through. */
  refusedByFence: number;
  erased: boolean; users: number; liveSessions: number; anonymousRowsAfter: number; ipRowsAfter: number;
  changeRows: number; counterRows: number; retry?: string;
}

/**
 * One race. `audits` false is the hot-path control: that writer never waits on the erasure, so it
 * is let finish before the pause ends. The retry is the person pressing again after a refusal,
 * from the same session when it is still live and from a fresh sign-in when the writer took it.
 */
async function race(writer: string, arm: Arm, order: Order, audits = true): Promise<Reading> {
  scenarioIp = `10.${26 + Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
  const p = await person();
  const run = await arm(p);
  const tag = randomUUID().slice(0, 8);
  const [H, E, W] = [`fix026-hold-${tag}`, `fix026-erase-${tag}`, `fix026-write-${tag}`];
  const erEnded: string[] = []; const wrEnded: string[] = [];
  const hold = named(H); const er = watched(named(E), erEnded); const wr = watched(named(W), wrEnded);
  const before = await deadlocks();
  const releases: string[] = [];
  try {
    let release!: () => void; let locked!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    const isLocked = new Promise<void>((r) => { locked = r; });
    const holding = hold.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${ACCOUNT_THREAD_STRUCTURE_LOCK_CLASS}, hashtext(${p.accountId}))`);
      locked();
      await released;
    });
    await isLocked;
    const route = settle(erase(p.eraser, routeDeps(er.db, releases)));
    expect(await blockedOn(E, H, 10_000), "the erasure holds the account row and waits on the pause").not.toBeNull();
    const write = settle(run(wr.db));
    const writerQ = audits ? await blockedOn(W, E, 10_000) : null;
    if (!audits) await write;
    if (order === "erasure waits last") await sleep(PAST_THE_DEADLOCK_TIMEOUT_MS);
    release();
    await holding;
    const both = Promise.all([route, write]);
    const erasureQ = await blockedOn(E, W, 3_000, both);
    const [r, w] = await both;
    const reading: Reading = {
      writer, order, route: r.ok ? await said(r.v) : `threw ${codeOf(r.e)}`, releases: releases.length,
      writerAnswer: w.ok ? "ok" : codeOf(w.e), writerMessage: w.ok ? null : String((w.e as Error)?.message ?? w.e),
      writerWaitedOn: lockOf(writerQ), erasureWaitedOn: lockOf(erasureQ), deadlocks: 0,
      victims: [...(erEnded.includes("40P01") ? ["erasure"] : []), ...(wrEnded.includes("40P01") ? ["writer"] : [])],
      refusedByFence: wrEnded.filter((c) => c === "account_erased").length,
      ...(await state(p)),
    };
    if (!reading.erased) {
      const [d] = await db().select({ revokedAt: sessions.revokedAt }).from(sessions).where(eq(sessions.id, p.eraserSession));
      const token = d && d.revokedAt === null ? p.eraser : (await signedIn(p)).token;
      const again = await erase(token, routeDeps(owned!.db, releases));
      reading.retry = `${await said(again)} from ${token === p.eraser ? "the same session" : "a new sign-in"}, releases ${releases.length}, erased ${(await state(p)).erased}`;
    }
    return reading;
  } finally {
    await Promise.all([hold.close(), er.close(), wr.close()]);
    await gone(H, E, W);
    lastDeadlocks = await deadlocks() - before;
  }
}

async function measured(writer: string, arm: Arm, order: Order, audits = true): Promise<Reading> {
  const reading = await race(writer, arm, order, audits);
  reading.deadlocks = lastDeadlocks;
  if (READINGS) appendFileSync(READINGS, `${JSON.stringify(reading)}\n`);
  return reading;
}

/** Present a token the arm's setup already rotated once, on the arm's surface. */
const presentAgain = (f: Family, opts: { grace: boolean; attemptId?: string }) => (h: unknown) =>
  auth().refresh(ctxOn(h), { refreshToken: f.refresh, ...(opts.attemptId ? { attemptId: opts.attemptId } : {}) },
    opts.grace ? { concurrentGrace: true, surface: "cookie" } : {});

/** The writer's answer, by class: a mint refuses, a reducer finds nothing to do. */
type Expected = "ok" | { code: string; message?: string };
const REVOKED: Expected = { code: "refresh_revoked", message: "invalid refresh token" };
const ERASED: Expected = { code: "account_erased" };

const WRITERS: Array<[string, Arm, Expected]> = [
  ["convergeGrace (a cookie renewal inside the grace window)", async (p) => {
    const f = await family(p);
    await auth().refresh(ctxOn(db(), at(1_000)), { refreshToken: f.refresh }, { concurrentGrace: true, surface: "cookie" });
    return presentAgain(f, { grace: true });
  }, REVOKED],
  ["replayRotation (a retried attempt whose answer was lost)", async (p) => {
    const f = await family(p);
    await auth().refresh(ctxOn(db(), at(1_000)), { refreshToken: f.refresh, attemptId: "fix026-attempt" }, {});
    return presentAgain(f, { grace: false, attemptId: "fix026-attempt" });
  }, REVOKED],
  ["recoverLostRotation (a stale cookie after a lost answer)", async (p) => {
    const f = await family(p);
    await auth().refresh(ctxOn(db(), at(16 * 60_000)), { refreshToken: f.refresh }, { concurrentGrace: true, surface: "cookie" });
    return presentAgain(f, { grace: true });
  }, REVOKED],
  ["sweepFamily (a spent token presented again)", async (p) => {
    const f = await family(p);
    await auth().refresh(ctxOn(db(), at(1_000)), { refreshToken: f.refresh }, {});
    return presentAgain(f, { grace: false });
  }, REVOKED],
  ["revokeClaimedSessions (sign out every other web session)", async (p) => {
    const caller = await family(p, new Date());
    await family(p);
    return (h) => auth().revokeWebSessions(ctxOn(h, { userId: p.userId, accountId: p.accountId, sessionId: caller.sessionId }));
  }, "ok"],
  ["logout, every device (hosted)", async (p) => {
    const caller = await family(p, new Date());
    return (h) => auth().logout(ctxOn(h, { userId: p.userId, accountId: p.accountId, sessionId: caller.sessionId }), { allDevices: true });
  }, "ok"],
  ["logout, this session (hosted)", async (p) => {
    const caller = await family(p);
    return (h) => auth().logout(ctxOn(h, { userId: p.userId, accountId: p.accountId, sessionId: caller.sessionId }), {});
  }, "ok"],
  ["logout by refresh token (the web's sign-out)", async (p) => {
    const f = await family(p);
    return (h) => auth().logout(ctxOn(h), { refreshToken: f.refresh });
  }, "ok"],
  ["issueDesktopLink (locks the user row, then audits)", async (p) => {
    return (h) => auth().issueDesktopLink(ctxOn(h, { userId: p.userId, accountId: p.accountId }));
  }, ERASED],
  ["claimDesktopApproval (burns a confirmed approval, then mints)", async (p) => {
    const verifier = generateToken();
    const { approvalId } = await auth().issueDesktopApproval(ctxOn(db()), { challenge: hashToken(verifier), label: "fix026" });
    await auth().confirmDesktopApproval(ctxOn(db(), { userId: p.userId, accountId: p.accountId, sessionId: p.eraserSession }), approvalId);
    return (h) => auth().claimDesktopApproval(ctxOn(h), { approvalId, verifier });
  }, ERASED],
  ["redeemDevicePair (burns a pairing token, then mints)", async (p) => {
    const minted = await mintPairingToken(ctxOn(db(), { userId: p.userId, accountId: p.accountId }), { grant: "device-pair", label: "fix026 phone" });
    return (h) => redeemDevicePair(ctxOn(h), auth(), { token: minted.token, kind: "mobile-android" });
  }, ERASED],
  ["changePassword (rewrites the credential, voids pending grants, signs every other session out)", async (p) => {
    await withPassword(p);
    const caller = await family(p, new Date());
    return (h) => auth().changePassword(ctxOn(h, { userId: p.userId, accountId: p.accountId, sessionId: caller.sessionId }),
      { currentPassword: PASSWORD, newPassword: `${PASSWORD}-next` });
  }, "ok"],
];

function answered(r: Reading): Expected {
  if (r.writerAnswer === "ok") return "ok";
  return r.writerMessage !== null && r.writerAnswer === "refresh_revoked"
    ? { code: r.writerAnswer, message: r.writerMessage } : { code: r.writerAnswer };
}

describe.skipIf(!PG_UP)("DELETE /account against a session writer that audits", () => {
  it("CONTROL: the pause alone, with no writer, erases", async () => {
    const r = await measured("no writer", async () => async () => undefined, "erasure waits last", false);
    expect({ route: r.route, erased: r.erased, releases: r.releases, victims: r.victims })
      .toEqual({ route: "200 erased cancelled", erased: true, releases: 1, victims: [] });
  }, 60_000);

  it("CONTROL: the hot-path renewal never waits on the erasure and both commit", async () => {
    const r = await measured("hot path (a live token renewed)", async (p) => {
      const f = await family(p);
      return (h) => auth().refresh(ctxOn(h), { refreshToken: f.refresh }, { concurrentGrace: true, surface: "cookie" });
    }, "erasure waits last", false);
    expect({ route: r.route, writer: r.writerAnswer, waited: r.writerWaitedOn, erased: r.erased, victims: r.victims })
      .toEqual({ route: "200 erased cancelled", writer: "ok", waited: "never", erased: true, victims: [] });
  }, 60_000);

  for (const [writer, arm, expected] of WRITERS) {
    for (const order of ["erasure waits last", "writer waits last"] as const) {
      it(`${writer} — ${order}`, async () => {
        const r = await measured(writer, arm, order);
        expect(r.writerWaitedOn, "the writer waited on the erasure's account row").toBe("accounts FOR SHARE");
        expect({
          route: r.route, victims: r.victims, erased: r.erased, liveSessions: r.liveSessions,
          anonymousRowsAfter: r.anonymousRowsAfter, ipRowsAfter: r.ipRowsAfter, writer: answered(r),
          refusedByFence: r.refusedByFence,
        }, `reading: ${JSON.stringify(r)}`).toEqual({
          route: "200 erased cancelled", victims: [], erased: true, liveSessions: 0,
          anonymousRowsAfter: 0, ipRowsAfter: 0, writer: expected,
          // A refusal is met once, by the arm that took the fence; a reducer finds nothing to do.
          refusedByFence: expected === "ok" ? 0 : 1,
        });
        // The refresh door never names theft for an account that is gone.
        expect(r.writerMessage ?? "").not.toMatch(/reuse/i);
      }, 60_000);
    }
  }

  /**
   * THE OTHER ORDER: the writer's fence first. A real convergence is paused after its fence by a
   * third connection holding the family's live tail; the erasure then waits at its own first
   * statement on the writer's share lock, the writer mints and commits, and the erasure takes what
   * it minted: the new token's hash is kept as an erased bearer and no session or token survives.
   */
  it("CONTROL: a writer whose fence came first commits its mint, and the erasure takes it", async () => {
    scenarioIp = `10.25.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
    const p = await person();
    const f = await family(p);
    await auth().refresh(ctxOn(db(), at(1_000)), { refreshToken: f.refresh }, { concurrentGrace: true, surface: "cookie" });
    const tag = randomUUID().slice(0, 8);
    const [H, E, W] = [`fix026-tail-${tag}`, `fix026-erase-${tag}`, `fix026-write-${tag}`];
    const erEnded: string[] = []; const wrEnded: string[] = [];
    const hold = named(H); const er = watched(named(E), erEnded); const wr = watched(named(W), wrEnded);
    const releases: string[] = [];
    try {
      let release!: () => void; let locked!: () => void;
      const released = new Promise<void>((r) => { release = r; });
      const isLocked = new Promise<void>((r) => { locked = r; });
      const holding = hold.db.transaction(async (tx) => {
        await tx.execute(sql`select id from refresh_tokens where family_id = ${f.familyId}
          and consumed_at is null and revoked_at is null for update`);
        locked();
        await released;
      });
      await isLocked;
      const write = settle(presentAgain(f, { grace: true })(wr.db));
      expect(lockOf(await blockedOn(W, H, 10_000)), "the writer is past its fence, at the tail").toBe("UPDATE refresh_tokens");
      const route = settle(erase(p.eraser, routeDeps(er.db, releases)));
      expect(lockOf(await blockedOn(E, W, 10_000)), "the erasure waits at its first statement").toBe("UPDATE accounts");
      release();
      await holding;
      const [r, w] = await Promise.all([route, write]);
      const minted = w.ok ? (w.v as { tokens?: { refreshToken: string } }).tokens?.refreshToken : undefined;
      const kept = minted === undefined ? -1
        : await count(sql`select count(*)::int as n from erased_bearers where token_hash = ${hashToken(minted)}`);
      const reading = {
        route: r.ok ? await said(r.v) : `threw ${codeOf(r.e)}`, writer: w.ok ? "ok" : codeOf(w.e),
        victims: [...(erEnded.includes("40P01") ? ["erasure"] : []), ...(wrEnded.includes("40P01") ? ["writer"] : [])],
        erased: (await state(p)).erased,
        sessions: await count(sql`select count(*)::int as n from sessions where account_id = ${p.accountId}`),
        tokens: await count(sql`select count(*)::int as n from refresh_tokens where account_id = ${p.accountId}`),
        mintedKept: kept, ipRowsAfter: (await state(p)).ipRowsAfter,
      };
      if (READINGS) appendFileSync(READINGS, `${JSON.stringify({ ...reading, case: "writer-first control" })}\n`);
      expect(reading).toEqual({
        route: "200 erased cancelled", writer: "ok", victims: [], erased: true, sessions: 0, tokens: 0,
        mintedKept: 1, ipRowsAfter: 0,
      });
    } finally {
      await Promise.all([hold.close(), er.close(), wr.close()]);
    }
  }, 60_000);
});

/**
 * THE ERASURE PARKED BEFORE `DELETE users`: a third connection holds one of the account's
 * `auth_events` rows, so the erasure has deleted every credential table and waits at its last
 * statement before the users delete. A writer that lands a row keyed to the user in that window
 * makes `DELETE users` refuse (23503), or, over a row the erasure already deleted while it holds
 * `users`, makes the erasure a deadlock victim (40P01); either way after the subscription release.
 * Each writer here opens on the account row now, waits behind the erasure and is refused.
 */
interface Parked { label: string; route: string; erasureEnded: string[]; writer: string; writerWaitedOn: string; erased: boolean }
type ParkWriter = (h: unknown, p: Person, prior: Record<string, string>) => Promise<unknown>;
type ParkPrior = (p: Person) => Promise<Record<string, string>>;
const PASSWORD = "long-signin-password";
const none: ParkPrior = async () => ({});

/**
 * `at` is the row the third connection holds: one of the account's `auth_events` (the erasure waits
 * at `DELETE auth_events`, its last statement before `DELETE users`), or an invitation bound to the
 * user's address (it waits at the redaction, inside step 7 past every credential delete).
 */
async function parked(label: string, prior: ParkPrior, writer: ParkWriter, at: "auth_events" | "invites" = "auth_events"): Promise<Parked> {
  scenarioIp = `10.${26 + Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
  const p = await person();
  await db().execute(sql`insert into auth_events (account_id, user_id, event, ip) values (${p.accountId}, ${p.userId}, 'login', '10.25.0.1')`);
  const invite = at === "invites"
    ? (await db().insert(invites).values({ codeHash: hashToken(generateToken()), email: await emailOf(p), expiresAt: new Date(Date.now() + 86_400_000) })
      .returning({ id: invites.id }))[0]!.id
    : null;
  const before = await prior(p);
  const tag = randomUUID().slice(0, 8);
  const [H, E, W] = [`fix026-park-${tag}`, `fix026-erase-${tag}`, `fix026-write-${tag}`];
  const erEnded: string[] = []; const wrEnded: string[] = [];
  const hold = named(H); const er = watched(named(E), erEnded); const wr = watched(named(W), wrEnded);
  const releases: string[] = [];
  try {
    let release!: () => void; let locked!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    const isLocked = new Promise<void>((r) => { locked = r; });
    const holding = hold.db.transaction(async (tx) => {
      if (invite !== null) await tx.execute(sql`select id from invites where id = ${invite} for update`);
      else await tx.execute(sql`select id from auth_events where account_id = ${p.accountId} limit 1 for update`);
      locked();
      await released;
    });
    await isLocked;
    const route = settle(erase(p.eraser, routeDeps(er.db, releases)));
    expect(lockOf(await blockedOn(E, H, 15_000)), "the erasure is parked where the held row stops it")
      .toBe(invite !== null ? "UPDATE invites" : "DELETE auth_events");
    const write = settle(writer(wr.db, p, before));
    const writerWaitedOn = lockOf(await blockedOn(W, E, 8_000, write));
    if (writerWaitedOn !== "never") await sleep(PAST_THE_DEADLOCK_TIMEOUT_MS);
    release();
    await holding;
    const [r, w] = await Promise.all([route, write]);
    const reading: Parked = {
      label, route: r.ok ? await said(r.v) : `threw ${codeOf(r.e)}`, erasureEnded: erEnded,
      // A writer whose answer says nothing (the resend's `ok`) states what it did instead.
      writer: w.ok ? (typeof w.v === "string" ? w.v : "ok") : codeOf(w.e), writerWaitedOn, erased: (await state(p)).erased,
    };
    if (READINGS) appendFileSync(READINGS, `${JSON.stringify({ ...reading, case: `parked at ${at}` })}\n`);
    return reading;
  } finally {
    await Promise.all([hold.close(), er.close(), wr.close()]);
    if (invite !== null) await db().delete(invites).where(eq(invites.id, invite));
  }
}

const asUser = (h: unknown, p: Person): ServiceContext =>
  ctxOn(h, { userId: p.userId, accountId: p.accountId, sessionId: p.eraserSession });
const authorizeQuery = () => ({ client_id: "tf-macos", redirect_uri: "trafficflow://auth", code_challenge: "A".repeat(43),
  code_challenge_method: "S" + "256", state: "fix026" }) as never;
const withPassword: ParkPrior = async (p) => {
  await db().insert(credentials).values({ userId: p.userId, accountId: accountOfUser(p.userId), passwordHash: await makeTestAuthDeps().passwordHasher.hash(PASSWORD), algo: "scrypt" });
  return {};
};
const emailOf = async (p: Person): Promise<string> =>
  (await db().select({ email: users.email }).from(users).where(eq(users.id, p.userId)))[0]!.email;
const approval: ParkPrior = async () => {
  const { approvalId } = await auth().issueDesktopApproval(ctxOn(db()), { challenge: hashToken(generateToken()), label: "fix026" });
  return { approvalId };
};

const PARKED: Array<[string, ParkPrior, ParkWriter, string]> = [
  ["issueDesktopLink (CONTROL: fenced in round 1)", none, (h, p) => auth().issueDesktopLink(asUser(h, p)), "account_erased"],
  ["generateRecoveryCodes, no prior codes", none, (h, p) => auth().generateRecoveryCodes(asUser(h, p)), "account_erased"],
  ["generateRecoveryCodes, over existing codes", async (p) => {
    const batchId = randomUUID();
    for (let i = 0; i < 3; i++) await db().insert(recoveryCodes).values({ userId: p.userId, accountId: accountOfUser(p.userId), codeHash: hashToken(generateToken()), batchId });
    return {};
  }, (h, p) => auth().generateRecoveryCodes(asUser(h, p)), "account_erased"],
  ["totpEnroll, no prior secret", none, (h, p) => auth().totpEnroll(asUser(h, p)), "account_erased"],
  ["authorize, no prior request", none, (h, p) => auth().authorize(asUser(h, p), authorizeQuery()), "account_erased"],
  ["authorize, over a prior request", async (p) => {
    await auth().authorize(asUser(db(), p), authorizeQuery());
    return {};
  }, (h, p) => auth().authorize(asUser(h, p), authorizeQuery()), "account_erased"],
  ["confirmDesktopApproval (binds an approval to the user)", approval,
    (h, p, b) => auth().confirmDesktopApproval(asUser(h, p), b.approvalId!), "account_erased"],
  ["denyDesktopApproval (binds an approval to the user)", approval,
    (h, p, b) => auth().denyDesktopApproval(asUser(h, p), b.approvalId!), "account_erased"],
  ["login, no factor (the enrollment session)", withPassword,
    async (h, p) => auth().login(ctxOn(h), { email: await emailOf(p), password: PASSWORD }), "credential_refused"],
  ["login, a factor enrolled (the login token)", async (p) => {
    await withPassword(p);
    const { ciphertext, keyVersion } = await makeTestAuthDeps().keyProvider.encrypt("JBSWY3DPEHPK3PXP");
    await db().insert(totpSecrets).values({ userId: p.userId, accountId: accountOfUser(p.userId), secretEnc: ciphertext, keyVersion, activated: true });
    return {};
  }, async (h, p) => auth().login(ctxOn(h), { email: await emailOf(p), password: PASSWORD }), "credential_refused"],
  ["webauthnRegisterOptions (the registration challenge)", none,
    (h, p) => auth().webauthnRegisterOptions(asUser(h, p)), "account_erased"],
  ["stepUpWebauthnOptions (the step-up challenge)", async (p) => {
    await db().insert(webauthnCredentials).values({ userId: p.userId, accountId: accountOfUser(p.userId), credentialId: `fix026-${randomUUID()}`, publicKey: "AAAA" });
    return {};
  }, (h, p) => auth().stepUpWebauthnOptions(asUser(h, p)), "account_erased"],
];

describe.skipIf(!PG_UP)("DELETE /account parked before DELETE users, against a writer of a row keyed to the user", () => {
  for (const [label, prior, writer, refused] of PARKED) {
    it(label, async () => {
      const r = await parked(label, prior, writer);
      expect({ route: r.route, erased: r.erased, erasureEnded: r.erasureEnded, writer: r.writer }, `reading: ${JSON.stringify(r)}`)
        .toEqual({ route: "200 erased cancelled", erased: true, erasureEnded: [], writer: refused });
    }, 60_000);
  }
});

/**
 * A third connection holds the invitation row, parking erasure before it deletes the user.
 * A verification resend waits at the account fence. A pairing token waits on its user foreign
 * key and is refused when the user is gone.
 */
const mailing = (spy: SpyMailer) => makeAuthService(makeTestAuthDeps({}, new MailService({
  mailer: spy, config: { appUrl: "https://ohmail.app", siteUrl: "https://ohmail.app", supportEmail: "support@ohmail.app" },
  throttleKeys: throttleKeysFor(makeTestAuthDeps().keyProvider),
})));

const STEP_SEVEN_WRITERS: Array<[string, ParkWriter, string, string]> = [
  // Its answer is `{ ok: true }` either way, by design: what it did is whether a link was mailed.
  ["the verification resend (a link keyed to the user)", async (h, p) => {
    const spy = new SpyMailer();
    await mailing(spy).resendVerification(asUser(h, p));
    return spy.sent.length === 0 ? "mailed nothing" : "mailed a link";
  }, "mailed nothing", "accounts FOR SHARE"],
  ["a pairing token minted without a session (keyed to its creator)", (h, p) => {
    return mintPairingToken(ctxOn(h, { userId: p.userId, accountId: p.accountId }), { grant: "device-pair", label: "fix026 phone" });
  }, "23503", "users FOR KEY SHARE"],
];

describe.skipIf(!PG_UP)("DELETE /account parked inside step 7, against a writer outside the fence", () => {
  for (const [label, writer, refused, waited] of STEP_SEVEN_WRITERS) {
    it(label, async () => {
      const r = await parked(label, none, writer, "invites");
      expect({ route: r.route, erased: r.erased, erasureEnded: r.erasureEnded, writer: r.writer, waited: r.writerWaitedOn },
        `reading: ${JSON.stringify(r)}`).toEqual({
        route: "200 erased cancelled", erased: true, erasureEnded: [], writer: refused, waited,
      });
    }, 60_000);
  }

  /**
   * THE HOSTED AUDIT reads the erasure stamp and inserts its row as two statements, so an erasure can
   * commit between them. Its row then names nobody and the key refuses it: the row is dropped, and a
   * stranger's failed sign-in is still answered as one. The user row goes inside the sign-in's verify.
   */
  it("a failed sign-in whose user went between the stamp read and its trail row is still refused, and leaves no row", async () => {
    scenarioIp = `10.${26 + Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
    const [a] = await db().insert(accounts).values({ name: "fix026" }).returning();
    made.push(a!.id);
    const email = `fix026-${randomUUID().slice(0, 8)}@erase.test`;
    const [u] = await db().insert(users).values({ accountId: a!.id, email }).returning();
    const deps = makeTestAuthDeps();
    const verify = deps.passwordHasher.verify.bind(deps.passwordHasher);
    deps.passwordHasher.verify = async (pw, hash) => {
      await db().delete(users).where(eq(users.id, u!.id));
      return verify(pw, hash);
    };
    const answer = await makeAuthService(deps).login(ctxOn(db()), { email, password: "WRONG" })
      .then(() => "ok", (e: unknown) => codeOf(e));
    expect(answer).toBe("credential_refused");
    expect(await count(sql`select count(*)::int as n from auth_events where ip = ${scenarioIp}`)).toBe(0);
  }, 60_000);
});

/**
 * A KEYED WRITER THAT TAKES THE CHANGE-LOG COUNTER, against DELETE /account: a thread merge and a
 * folder dismiss with an Idempotency-Key. The writer is parked at its first change row (a third
 * connection holds the next seq), so it holds the counter and its data rows; the erasure then runs
 * until it waits on the writer. While the key's claim read the account row only after the counter,
 * that was a cycle (40P01). The writer now opens on the account row, so the erasure's stamp waits
 * behind it and both commit; with the erasure first, the writer waits at its first statement and is
 * refused 410. A dismiss used to read no erasure stamp there: it wrote a change row and the counter
 * row back for the erased account, or answered 500.
 */
interface Held { mailboxId: string; threadIds: [string, string]; folderId: string; createdId: string }

async function held(p: Person): Promise<Held> {
  const tag = randomUUID().slice(0, 8);
  const now = new Date();
  const [mb] = await db().insert(mailboxes).values({
    accountId: p.accountId, provider: "imap", address: `fix026-${tag}@erase.test`,
    organizerRole: "organizer", organizeConsentedAt: now, trashFolder: "Trash",
  }).returning();
  await db().insert(accountSettings).values({ accountId: p.accountId, foldersEnabledAt: now, updatedAt: now });
  await db().insert(accountSyncState).values({ accountId: p.accountId });
  const ts = await db().insert(threads).values([{ accountId: p.accountId }, { accountId: p.accountId }]).returning();
  for (const [i, t] of ts.entries()) {
    await db().insert(messages).values({
      accountId: p.accountId, mailboxId: mb!.id, threadId: t.id, bodyHash: `fix026-${tag}-${i}`,
      dedupKey: `fix026:${tag}:${i}`, subject: "hello", nativeLocator: { folder: "INBOX", ref: `1:${i + 1}` },
    });
  }
  const [f] = await db().insert(mailboxFolders).values({ mailboxId: mb!.id, accountId: mb!.accountId, folder: "Projects" }).returning();
  await db().insert(folderOps).values({
    accountId: p.accountId, mailboxId: mb!.id, folderId: f!.id, op: "rename", toFolder: "Elsewhere",
    status: "failed", error: "exists",
  });
  const [c] = await db().insert(mailboxFolders).values({ mailboxId: mb!.id, accountId: mb!.accountId, folder: "Fresh" }).returning();
  await db().insert(folderOps).values({
    accountId: p.accountId, mailboxId: mb!.id, folderId: c!.id, op: "create", status: "failed", error: "exists",
  });
  return { mailboxId: mb!.id, threadIds: [ts[0]!.id, ts[1]!.id], folderId: f!.id, createdId: c!.id };
}

const KEYED: Array<[string, (h: unknown, p: Person, d: Held) => Promise<unknown>]> = [
  ["thread merge", (h, p, d) => new ThreadService().merge(ctxOn(h, { accountId: p.accountId }),
    { threadIds: d.threadIds }, { idempotency: { key: `fix026-merge-${p.accountId}`, requestHash: "fix026" } })],
  ["folder dismiss", (h, p, d) => new FolderOpsService().dismiss(ctxOn(h, { accountId: p.accountId }),
    d.folderId, { idempotency: { key: `fix026-dismiss-${p.accountId}`, requestHash: "fix026" } })],
];

/** A third party holding an uncommitted change row at the account's next seq; rolled back on release. */
async function holdNextSeq(h: OwnedDb, accountId: string): Promise<{ release: () => void; done: Promise<unknown> }> {
  let reach!: () => void; let go!: () => void;
  const reached = new Promise<void>((r) => { reach = r; });
  const gone = new Promise<void>((r) => { go = r; });
  const done = h.db.transaction(async (tx) => {
    const rows = await tx.execute(sql`select greatest(s.next_seq, coalesce((select max(c.seq) from change_log c
      where c.account_id = ${accountId}), 0)) + 1 as next from account_sync_state s where s.account_id = ${accountId}`);
    const next = BigInt(String((rows as unknown as Array<{ next: unknown }>)[0]!.next));
    await tx.insert(changeLog).values({ accountId, seq: next, entityType: "settings", entityId: accountId, op: "update" });
    reach();
    await gone;
    tx.rollback();
  }).catch(() => undefined);
  await reached;
  return { release: go, done };
}

describe.skipIf(!PG_UP)("DELETE /account against a keyed writer that takes the change-log counter", () => {
  for (const [label, run] of KEYED) {
    it(`${label}, parked holding the counter: the erasure waits on it, and both commit`, async () => {
      const p = await person();
      const d = await held(p);
      const tag = randomUUID().slice(0, 8);
      const [H, E, W] = [`fix026-seq-${tag}`, `fix026-erase-${tag}`, `fix026-write-${tag}`];
      const erEnded: string[] = []; const wrEnded: string[] = [];
      const hold = named(H); const er = watched(named(E), erEnded); const wr = watched(named(W), wrEnded);
      try {
        const seq = await holdNextSeq(hold, p.accountId);
        const write = settle(run(wr.db, p, d));
        const parked = await blockedOn(W, H, 10_000);
        const route = settle(erase(p.eraser, routeDeps(er.db, [])));
        const erasureWaited = await blockedOn(E, W, 10_000);
        seq.release();
        await seq.done;
        const [r, w] = await Promise.all([route, write]);
        const reading = {
          parked: parked !== null, erasureWaited: erasureWaited !== null,
          route: r.ok ? await said(r.v) : `threw ${codeOf(r.e)}`, writer: w.ok ? "ok" : codeOf(w.e),
          victims: [...(erEnded.includes("40P01") ? ["erasure"] : []), ...(wrEnded.includes("40P01") ? ["writer"] : [])],
          erased: (await state(p)).erased,
        };
        if (READINGS) appendFileSync(READINGS, `${JSON.stringify({ ...reading, case: `keyed ${label}, writer first` })}\n`);
        expect(reading).toEqual({
          parked: true, erasureWaited: true, route: "200 erased cancelled", writer: "ok", victims: [], erased: true,
        });
      } finally {
        await Promise.all([hold.close(), er.close(), wr.close()]);
      }
    }, 60_000);
  }

  it("thread merge, the erasure first: the merge waits at its first statement and is refused 410", async () => {
    let d!: Held;
    const r = await measured("keyed thread merge", async (p) => {
      d = await held(p);
      return (h) => KEYED[0]![1](h, p, d);
    }, "writer waits last");
    expect({ route: r.route, writer: r.writerAnswer, waited: r.writerWaitedOn, erased: r.erased, victims: r.victims },
      `reading: ${JSON.stringify(r)}`).toEqual({
      route: "200 erased cancelled", writer: "account_erased", waited: "accounts FOR SHARE", erased: true, victims: [],
    });
  }, 60_000);

  const DISMISS: Array<[string, (h: unknown, p: Person, d: Held) => Promise<unknown>]> = [
    ["a failed create, no key", (h, p, d) => new FolderOpsService().dismiss(ctxOn(h, { accountId: p.accountId }), d.createdId)],
    ["a failed rename, keyed", KEYED[1]![1]],
  ];
  for (const [label, run] of DISMISS) {
    it(`folder dismiss of ${label}, the erasure first: refused 410, and nothing of the account comes back`, async () => {
      const r = await measured(`folder dismiss of ${label}`, async (p) => {
        const d = await held(p);
        return (h) => run(h, p, d);
      }, "writer waits last");
      expect({
        route: r.route, writer: r.writerAnswer, waited: r.writerWaitedOn, erased: r.erased, victims: r.victims,
        changeRows: r.changeRows, counterRows: r.counterRows,
      }, `reading: ${JSON.stringify(r)}`).toEqual({
        route: "200 erased cancelled", writer: "account_erased", waited: "accounts FOR SHARE", erased: true, victims: [],
        changeRows: 0, counterRows: 0,
      });
    }, 60_000);
  }
});

/**
 * A BACKLOG WALK TAKES NO ACCOUNT ROW (`KNOWN_READINGS` of `rule-lock-order-census.test.ts`): it holds a rule and
 * then asks for a letter's folder row, while the erasure of a small account, in the request, holds the folder rows and
 * asks for the rule. Postgres ends the side that has waited its second first, here the erasure: it is undone whole,
 * the person is told to try again and stays signed in, and the next press takes everything, late rows included.
 */
describe.skipIf(!PG_UP)("DELETE /account crosswise with a backlog walk", () => {
  it("undoes the erasure whole, answers a retry, and the next press leaves nothing", async () => {
    const p = await person();
    const d = await held(p);
    const [letter] = await db().select({ id: messages.id }).from(messages).where(eq(messages.mailboxId, d.mailboxId)).limit(1);
    await db().insert(folderState).values({
      accountId: p.accountId, messageId: letter!.id, desiredFolder: "INBOX", observedFolder: "INBOX", lastSetBy: "us",
    });
    const ruleOf = { accountId: p.accountId, kind: "sender", match: "mila@erase.test", destination: "INBOX", provenance: "manual" } as const;
    await db().insert(rules).values(ruleOf);
    const tag = randomUUID().slice(0, 8);
    const [E, W] = [`fix026-erase-${tag}`, `fix026-write-${tag}`];
    const erEnded: string[] = []; const wrEnded: string[] = [];
    const er = watched(named(E), erEnded); const wr = watched(named(W), wrEnded);
    try {
      let route!: Promise<Settled<Response>>;
      const walk = settle(wr.db.transaction(async (tx) => {
        await tx.update(rules).set({ updatedAt: new Date() }).where(eq(rules.accountId, p.accountId));
        route = settle(erase(p.eraser, routeDeps(er.db, [])));
        expect(await blockedOn(E, W, 10_000)).toMatch(/delete from "rules"/);
        await tx.select({ id: folderState.messageId }).from(folderState).where(eq(folderState.accountId, p.accountId)).for("update");
      }));
      const w = await walk;
      const r = await route;
      expect({ walk: w.ok ? "ok" : codeOf(w.e), route: r.ok ? await said(r.v) : codeOf(r.e), erEnded, wrEnded })
        .toEqual({ walk: "ok", route: "503 erasure_contended", erEnded: ["40P01"], wrEnded: [] });
      // Nothing half done: no stamp, the person and their session, every letter.
      const after = await state(p);
      expect([after.erased, after.users, after.liveSessions]).toEqual([false, 1, 1]);
      expect(await db().select({ id: messages.id }).from(messages).where(eq(messages.accountId, p.accountId))).toHaveLength(2);
      // The account lives, so a write in between lands. The same session presses again.
      await db().insert(rules).values({ ...ruleOf, match: "noor@erase.test" });
      expect(await said(await erase(p.eraser, routeDeps(owned!.db, [])))).toBe("200 erased cancelled");
      const gone = await state(p);
      expect([gone.erased, gone.users, gone.liveSessions, gone.changeRows, gone.counterRows]).toEqual([true, 0, 0, 0, 0]);
      expect(await db().select({ id: rules.id }).from(rules).where(eq(rules.accountId, p.accountId))).toEqual([]);
    } finally {
      await Promise.all([er.close(), wr.close()]);
    }
  }, 60_000);
});

/**
 * THE SESSION REAPER AGAINST AN ERASURE THAT HAS DELETED THE ACCOUNT'S PUSH ROWS. The erasure deletes
 * them before it takes the sessions at step 7, and the reaper prunes the rows of the families it reaps
 * while it holds their sessions: a reaper that waited on those rows would wait on a transaction about
 * to wait on it. A row another transaction holds is passed over, so the reaper finishes under a
 * one-second lock timeout, and the unheld row of another account goes.
 */
describe.skipIf(!PG_UP)("the session reaper beside an uncommitted delete of an account's push rows", () => {
  it("does not wait: the held row is passed over, the other account's row goes", async () => {
    const stale = async (p: Person): Promise<string> => {
      const familyId = randomUUID();
      const now = Date.now();
      await db().insert(sessions).values({
        accountId: p.accountId, userId: p.userId, familyId, accessTokenHash: hashToken(generateToken()),
        accessExpiresAt: new Date(now - 86_400_000), refreshExpiresAt: new Date(now - 86_400_000),
        lastSeenAt: new Date(now - 91 * 86_400_000),
      });
      const id = randomUUID();
      await db().insert(pushSubscriptions).values({
        id, accountId: p.accountId, transport: "webpush", endpoint: `https://push.test/${familyId}`, sessionFamilyId: familyId,
      });
      return id;
    };
    const erased = await person();
    const other = await person();
    const heldRow = await stale(erased);
    const freeRow = await stale(other);

    const holder = named("c0056-holder");
    const u = new URL(PG_TEST_URL);
    u.searchParams.set("lock_timeout", "1000");
    const reaper = makeOwnedDb(u.toString());
    let release!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    let took!: () => void;
    const taken = new Promise<void>((r) => { took = r; });
    const holding = holder.db.transaction(async (tx) => {
      await tx.delete(pushSubscriptions).where(eq(pushSubscriptions.accountId, erased.accountId));
      took();
      await released;
      throw new Error("rolled back");
    }).catch(() => "rolled back");
    try {
      await taken;
      const reaped = await reapStaleWebSessions(reaper.db as unknown as Tx, new Date()).then((r) => r.reaped, codeOf);
      expect(typeof reaped === "number" && reaped >= 2, `the reaper answered ${String(reaped)}`).toBe(true);
    } finally {
      release();
      await holding;
      await Promise.all([holder.close(), reaper.close()]);
    }
    const left = await db().select({ id: pushSubscriptions.id }).from(pushSubscriptions)
      .where(inArray(pushSubscriptions.id, [heldRow, freeRow]));
    expect(left.map((r) => r.id), "the reaper waited, or took the held row, or left the free one").toEqual([heldRow]);
  }, 60_000);
});
