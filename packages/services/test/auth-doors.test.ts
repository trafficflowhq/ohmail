import { describe, it, expect, vi } from "vitest";
import { eq, like, sql } from "drizzle-orm";
import { generateSync } from "otplib";
import { makeTestDb } from "@trafficflow/db/testing";
import { accountSettings, accounts, bindDb, refreshTokens, sessions, users } from "@trafficflow/db";
import { authThrottle, loginTokens, pruneAuthThrottle, pruneSignInRecords, SIGN_IN_RECORD_RETENTION_MS } from "@trafficflow/db/cloud";
import { SoftwareAuthenticator } from "./webauthn-authenticator.js";
import {
  AuthService, MailService, SpyMailer, dbFor, hashToken, resolveSession, makeTestAuthDeps, throttleKeysFor, ServiceError,
  type AuthDeps, type MailerPort, type ServiceContext, type SessionUser,
} from "../src/index.js";

/**
 * THE SIGN-IN DOORS A STRANGER CAN NO LONGER HOLD SHUT (audit rows login-lockout-dos, totp-slow-grind,
 * throttle-plaintext-email-keys). Before: five wrong passwords from anywhere locked the address AND
 * the user for everybody, factor codes were a flat 480 a day with nobody told, and every typed
 * address sat in `auth_throttle` in the clear. Now a stranger fills only their own (address,
 * client) bucket, clients that never signed in meet a ceiling that slows rather than locks, the
 * pre-session factor has a day cap with a notice, and no key carries an address.
 */
type Db = Awaited<ReturnType<typeof makeTestDb>>;
const START = new Date("2026-09-26T10:00:00.000Z");
const PASSWORD = "account-signin-password";

class Clock {
  constructor(public t: Date = new Date(START)) {}
  now = (): Date => this.t;
  advance(ms: number): void { this.t = new Date(this.t.getTime() + ms); }
}

async function harness(over: Parameters<typeof makeTestAuthDeps>[0] = {}, mailer?: MailerPort) {
  const db: Db = await makeTestDb();
  const clock = new Clock();
  const mail = mailer
    ? new MailService({
      mailer, config: { appUrl: "https://ohmail.app", siteUrl: "https://ohmail.app", supportEmail: "support@ohmail.app" },
      throttleKeys: throttleKeysFor(makeTestAuthDeps().keyProvider),
    })
    : undefined;
  const deps: AuthDeps = makeTestAuthDeps(over, mail);
  const svc = new AuthService(deps);
  // A door before sign-in holds a handle bound to nothing; a call that carries a session, its account's.
  const ctx = (ip: string, extra: Partial<ServiceContext> = {}): ServiceContext => ({
    db: extra.accountId === undefined ? bindDb(db, { account: null }) : dbFor(db, extra.accountId),
    accountId: "", userId: null, now: clock.now, requestId: "r", ip, ...extra,
  });
  return { db, clock, deps, svc, ctx };
}
type H = Awaited<ReturnType<typeof harness>>;

async function register(h: H, email: string): Promise<SessionUser> {
  const out = await h.svc.register(h.ctx("10.9.9.9"), { email, password: PASSWORD, displayName: "P", inviteCode: "INVITE-OK" });
  if (!("user" in out)) throw new Error("registration answered pending; the invite path mints a session");
  return out.user;
}
const attempt = (h: H, ip: string, email: string, password = "WRONG") =>
  h.svc.login(h.ctx(ip), { email, password }).then(() => "ok", (e: unknown) => (e as ServiceError).code ?? "threw");

describe("the password door: a stranger locks only themselves", () => {
  it("stranger A is locked, known B still signs in, unknown C is slowed at the ceiling, B still signs in", async () => {
    const h = await harness({ maxFailures: 5, maxAddressFailures: 20 });
    const { email } = await register(h, "owner@x.example");
    const known = "10.0.0.2";
    expect(await attempt(h, known, email, PASSWORD)).toBe("ok");
    // Enrollment alone must not exempt a client from the ceiling.
    const markers = () => h.db.select({ count: sql<number>`count(*)::int` }).from(authThrottle)
      .where(like(authThrottle.key, "known:%"));
    expect(await markers()).toEqual([{ count: 0 }]);
    const client = h.ctx(known);
    const login = await h.svc.login(client, { email, password: PASSWORD });
    if (login.status !== "enrollment") throw new Error("expected enrollment");
    const session = await resolveSession(bindDb(h.db, { account: null }), login.enrollmentToken, h.clock.now());
    const { accountId, userId } = login.user;
    const enrolled = { ...client, db: dbFor(h.db, accountId), accountId, userId, sessionId: session!.sessionId };
    const { secret } = await h.svc.totpEnroll(enrolled);
    await h.svc.totpActivate(enrolled, { code: generateSync({ secret, epoch: h.clock.now().getTime() / 1000 }) });
    expect(await markers()).toEqual([{ count: 1 }]);

    for (let i = 0; i < 5; i++) expect(await attempt(h, "10.0.0.1", "owner@x.example")).toBe("credential_refused");
    expect(await attempt(h, "10.0.0.1", "owner@x.example"), "A was not locked").toBe("account_locked");
    expect(await attempt(h, known, email, PASSWORD), "a stranger's failures locked the account holder").toBe("ok");

    // A's five count toward the ceiling; fifteen more strangers bring it to twenty.
    for (let i = 0; i < 15; i++) expect(await attempt(h, `10.1.0.${i + 1}`, "owner@x.example")).toBe("credential_refused");
    expect(await attempt(h, "10.2.0.1", "owner@x.example"), "the 21st never-seen client was not slowed").toBe("sign_in_slowed");
    expect(await attempt(h, known, email, PASSWORD), "the ceiling reached a known client").toBe("ok");
    h.clock.advance(31_000);
    const step = await h.svc.login(client, { email, password: PASSWORD });
    if (step.status !== "twofa_required") throw new Error("expected a second factor");
    const completed = await h.svc.totpVerify(client, {
      loginToken: step.loginToken, code: generateSync({ secret, epoch: h.clock.now().getTime() / 1000 }),
    });
    expect(completed.user.userId).toBe(userId);
  }, 60_000);

  it("the ceiling's 429 gives the client's own attempt back, so a slowed client is never locked by it", async () => {
    const h = await harness({ maxFailures: 5, maxAddressFailures: 20 });
    await register(h, "slowed@x.example");
    for (let i = 0; i < 20; i++) expect(await attempt(h, `10.8.0.${i + 1}`, "slowed@x.example")).toBe("credential_refused");
    const codes: string[] = [];
    for (let i = 0; i < 6; i++) codes.push(await attempt(h, "10.8.1.1", "slowed@x.example"));
    expect(codes, "the ceiling's refusals spent the client's own attempts").toEqual(Array(6).fill("sign_in_slowed"));
    const keys = throttleKeysFor(h.deps.keyProvider);
    const [bucket] = await h.db.select({ failures: authThrottle.failures }).from(authThrottle)
      .where(eq(authThrottle.key, `pw:${keys.address("slowed@x.example")}:${keys.client("10.8.1.1")}`));
    expect(bucket, "the slowed client has no bucket, so this reads nothing").toBeDefined();
    expect(bucket!.failures).toBe(0);
  }, 60_000);

  it("the ceiling answers 429 with a wait, never 423", async () => {
    const h = await harness({ maxAddressFailures: 20 });
    for (let i = 0; i < 20; i++) await attempt(h, `10.3.0.${i + 1}`, "ghost@x.example");
    const err = await h.svc.login(h.ctx("10.4.0.1"), { email: "ghost@x.example", password: "WRONG" }).catch((e: ServiceError) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect((err as ServiceError).httpStatus).toBe(429);
    expect(((err as ServiceError).details as { retryAfter?: number }).retryAfter).toBeGreaterThan(0);
  }, 60_000);

  it("a registered and an unregistered address answer the same sequence and walk the same statements", async () => {
    const h = await harness({ maxFailures: 5 });
    await register(h, "real@x.example");
    type QueryHandle = { query: (...args: unknown[]) => unknown };
    type Client = QueryHandle & { transaction: (run: (tx: QueryHandle) => unknown) => unknown };
    const client = (h.db as unknown as { $client: Client }).$client;
    const { query, transaction } = client;
    let statements = 0;
    function countQueries(handle: QueryHandle) {
      const read = handle.query.bind(handle);
      handle.query = (...args) => { statements++; return read(...args); };
    }
    countQueries(client);
    client.transaction = (run) => transaction.call(client, (tx) => {
      countQueries(tx);
      return run(tx);
    });
    let derivations = 0;
    const verify = h.deps.passwordHasher.verify.bind(h.deps.passwordHasher);
    h.deps.passwordHasher.verify = async (p, s) => { derivations++; return verify(p, s); };
    const run = async (email: string) => {
      const codes: string[] = [];
      const counts: number[] = [];
      const derived: number[] = [];
      // One client until it locks, then fresh clients until the address ceiling slows them (the 429
      // and the attempt it gives back).
      for (let i = 0; i < 45; i++) {
        statements = 0; derivations = 0;
        codes.push(await attempt(h, i < 25 ? "10.5.0.1" : `10.5.1.${i}`, email));
        counts.push(statements); derived.push(derivations);
      }
      return { codes, counts, derived };
    };
    const known = await run("real@x.example");
    const ghost = await run("ghost@x.example");
    client.query = query;
    client.transaction = transaction;
    expect(ghost.codes).toEqual(known.codes);
    expect(known.codes.slice(0, 6)).toEqual(["credential_refused", "credential_refused", "credential_refused", "credential_refused", "credential_refused", "account_locked"]);
    expect(known.codes.slice(25)).toEqual([...Array(15).fill("credential_refused"), ...Array(5).fill("sign_in_slowed")]);
    expect(ghost.derived, "hash work differs by branch").toEqual(known.derived);
    expect(Math.min(...ghost.counts), "the query probe saw no statement on a refusal").toBeGreaterThan(0);
    // The one named residual: a registered address's refusal writes its audit row (the erasure
    // fence read and the insert), after the verify. Everything before it is statement for statement.
    known.counts.forEach((n, i) => expect(n - ghost.counts[i]!, `attempt ${i + 1}`).toBe(known.codes[i] === "credential_refused" ? 2 : 0));
  }, 60_000);

  it("no throttle key names an address, and password failures never touch the factor key", async () => {
    const h = await harness();
    const user = await register(h, "someone@x.example");
    await attempt(h, "10.6.0.1", "someone@x.example");
    await attempt(h, "10.6.0.1", "nobody@x.example");
    await attempt(h, "10.6.0.2", "someone@x.example", PASSWORD);
    const keys = (await h.db.select({ key: authThrottle.key }).from(authThrottle)).map((r) => r.key);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.filter((k) => k.includes("@")), "a typed address in a key").toEqual([]);
    const factor = (await h.db.select().from(authThrottle).where(eq(authThrottle.key, `user:${user.userId}`)))[0];
    expect(factor?.failures ?? 0, "a password failure counted against the second factor").toBe(0);
    expect(keys.filter((k) => /^(pw|pwa|known):/.test(k)).every((k) => /^(pw|pwa|known):[0-9a-f]{32}(:[0-9a-f]{32})?$/.test(k)), keys.join(" ")).toBe(true);
  }, 60_000);

  it("known: is written by a completed sign-in only, never by a right password with a factor outstanding", async () => {
    const h = await harness();
    const user = await register(h, "twofa@x.example");
    // Enrol TOTP through a step-upped session, the suite's own shape.
    const [row] = await h.db.insert(sessions).values({
      accountId: user.accountId, userId: user.userId, familyId: crypto.randomUUID(), scope: "full",
      accessExpiresAt: new Date(h.clock.now().getTime() + 3_600_000), refreshExpiresAt: new Date(h.clock.now().getTime() + 7_200_000),
      lastTwofaAt: h.clock.now(), lastSeenAt: h.clock.now(),
    }).returning();
    const sctx = h.ctx("10.7.0.9", { userId: user.userId, accountId: user.accountId, sessionId: row!.id });
    const { secret } = await h.svc.totpEnroll(sctx);
    await h.svc.totpActivate(sctx, { code: generateSync({ secret, epoch: Math.floor(h.clock.now().getTime() / 1000) }) });
    const knownKeys = async () => (await h.db.select({ key: authThrottle.key }).from(authThrottle).where(like(authThrottle.key, "known:%"))).length;
    const before = await knownKeys();
    const step = await h.svc.login(h.ctx("10.7.0.1"), { email: "twofa@x.example", password: PASSWORD }) as { loginToken?: string };
    expect(step.loginToken).toBeTruthy();
    expect(await knownKeys(), "a password alone marked the client known").toBe(before);
    h.clock.advance(31_000);
    await h.svc.totpVerify(h.ctx("10.7.0.1"), { loginToken: step.loginToken!, code: generateSync({ secret, epoch: Math.floor(h.clock.now().getTime() / 1000) }) });
    expect(await knownKeys(), "the completed sign-in did not mark the client known").toBe(before + 1);
  }, 60_000);
});

describe("the second factor: a day cap, replays free, step-up untouched, the account told", () => {
  async function totpUser(h: H, email: string) {
    const user = await register(h, email);
    const [row] = await h.db.insert(sessions).values({
      accountId: user.accountId, userId: user.userId, familyId: crypto.randomUUID(), scope: "full",
      accessExpiresAt: new Date(h.clock.now().getTime() + 3_600_000), refreshExpiresAt: new Date(h.clock.now().getTime() + 7_200_000),
      lastTwofaAt: h.clock.now(), lastSeenAt: h.clock.now(),
    }).returning();
    const sctx = h.ctx("10.8.0.9", { userId: user.userId, accountId: user.accountId, sessionId: row!.id });
    const { secret } = await h.svc.totpEnroll(sctx);
    await h.svc.totpActivate(sctx, { code: generateSync({ secret, epoch: Math.floor(h.clock.now().getTime() / 1000) }) });
    return { user, secret, sctx };
  }
  const token = async (h: H, email: string) =>
    ((await h.svc.login(h.ctx("10.8.0.1"), { email, password: PASSWORD })) as { loginToken: string }).loginToken;

  it("pre-session refusals past the day cap lock the factor for the day, and a live session's step-up still admits", async () => {
    const h = await harness({ maxFailures: 5, maxFactorFailuresPerDay: 8 });
    const { user, secret, sctx } = await totpUser(h, "grind@x.example");
    const wrong = async () => h.svc.totpVerify(h.ctx("10.8.0.1"), { loginToken: await token(h, "grind@x.example"), code: "000000" })
      .then(() => "ok", (e: ServiceError) => e.code);
    for (let i = 0; i < 4; i++) expect(await wrong()).toBe("credential_refused");
    // Serve the 15-minute counter so only the day cap can refuse next.
    await h.db.update(authThrottle).set({ failures: 0, lockedUntil: null }).where(eq(authThrottle.key, `user:${user.userId}`));
    for (let i = 0; i < 4; i++) expect(await wrong()).toBe(i < 3 ? "credential_refused" : "account_locked");
    await h.db.update(authThrottle).set({ failures: 0, lockedUntil: null }).where(eq(authThrottle.key, `user:${user.userId}`));
    expect(await wrong(), "the day lock did not hold past the 15-minute one").toBe("account_locked");
    const day = (await h.db.select().from(authThrottle).where(eq(authThrottle.key, `factor-day:${user.userId}`)))[0]!;
    expect(day.lockedUntil!.getTime() - Date.now()).toBeGreaterThan(23 * 3_600_000);
    // The live session's step-up never reads the day key.
    h.clock.advance(31_000);
    await expect(h.svc.stepUpTotp(sctx, { code: generateSync({ secret, epoch: Math.floor(h.clock.now().getTime() / 1000) }) }))
      .resolves.toEqual({ ok: true });
  }, 60_000);

  it("a replayed code is not counted toward the day cap", async () => {
    const h = await harness({ maxFactorFailuresPerDay: 20 });
    const { user, secret } = await totpUser(h, "replay@x.example");
    h.clock.advance(31_000);
    const code = generateSync({ secret, epoch: Math.floor(h.clock.now().getTime() / 1000) });
    await h.svc.totpVerify(h.ctx("10.8.0.1"), { loginToken: await token(h, "replay@x.example"), code });
    for (let i = 0; i < 3; i++) {
      await h.svc.totpVerify(h.ctx("10.8.0.1"), { loginToken: await token(h, "replay@x.example"), code }).catch(() => {});
    }
    const day = (await h.db.select().from(authThrottle).where(eq(authThrottle.key, `factor-day:${user.userId}`)))[0];
    expect(day?.failures ?? 0, "a replay spent a day slot").toBe(0);
  }, 60_000);

  it("from twenty-one failures to one notice: the refusal returns while the mailer hangs, and the drain sends once a day", async () => {
    let release: () => void = () => {};
    const hang = new Promise<void>((r) => { release = r; });
    const spy = new SpyMailer();
    let hanging = true;
    const mailer: MailerPort = { send: async (...a) => { if (hanging) await hang; return spy.send(...(a as Parameters<SpyMailer["send"]>)); } };
    const h = await harness({ maxAddressFailures: 20 }, mailer);
    await register(h, "watched@x.example");
    for (let i = 0; i < 20; i++) expect(await attempt(h, `10.9.1.${i + 1}`, "watched@x.example")).toBe("credential_refused");
    // The 21st is refused at once: the notice is an intent row, not a send on this path.
    expect(await attempt(h, "10.9.2.1", "watched@x.example")).toBe("sign_in_slowed");
    expect(await attempt(h, "10.9.2.2", "watched@x.example")).toBe("sign_in_slowed");
    hanging = false; release();
    expect(await h.svc.drainSecurityNotices(h.ctx(""))).toEqual({ sent: 1, dropped: 0, failed: 0 });
    expect(spy.sent.map((s) => [s.to, s.template, (s.data as { kind: string }).kind])).toEqual([["watched@x.example", "security_notice", "sign_in_slowed"]]);
    expect(await h.svc.drainSecurityNotices(h.ctx("")), "a drained notice was sent twice").toEqual({ sent: 0, dropped: 0, failed: 0 });
    // The ceiling trips again within the day: no second notice.
    await attempt(h, "10.9.2.3", "watched@x.example");
    expect(await h.svc.drainSecurityNotices(h.ctx(""))).toEqual({ sent: 0, dropped: 0, failed: 0 });
    // An unregistered address trips the same way and tells nobody.
    for (let i = 0; i < 21; i++) await attempt(h, `10.9.3.${i + 1}`, "nobody@x.example");
    expect(await h.svc.drainSecurityNotices(h.ctx(""))).toEqual({ sent: 0, dropped: 1, failed: 0 });
  }, 60_000);

  it("a pre-session factor lock owes the account one notice", async () => {
    const spy = new SpyMailer();
    const h = await harness({ maxFailures: 3 }, spy);
    await totpUser(h, "factor@x.example");
    for (let i = 0; i < 3; i++) {
      await h.svc.totpVerify(h.ctx("10.8.0.1"), { loginToken: await token(h, "factor@x.example"), code: "000000" }).catch(() => {});
    }
    expect(await h.svc.drainSecurityNotices(h.ctx(""))).toMatchObject({ sent: 1 });
    expect(spy.sent.filter((s) => s.template === "security_notice").map((s) => (s.data as { kind: string }).kind)).toEqual(["factor_refused"]);
    const text = spy.sent.find((s) => s.template === "security_notice")!;
    expect(JSON.stringify(text), "the notice tells a person to change a password there is no page for").not.toMatch(/change your password/i);
  }, 60_000);

  it("a language read that throws leaves the notice owed, and the next drain sends it", async () => {
    const spy = new SpyMailer();
    const h = await harness({ maxFailures: 3 }, spy);
    const { user } = await totpUser(h, "stranded@x.example");
    for (let i = 0; i < 3; i++) {
      await h.svc.totpVerify(h.ctx("10.8.0.1"), { loginToken: await token(h, "stranded@x.example"), code: "000000" }).catch(() => {});
    }
    // The settings read fails as a dropped connection would: its table is not there for this drain.
    await h.db.execute(sql`alter table account_settings rename to account_settings_away`);
    await expect(h.svc.drainSecurityNotices(h.ctx(""))).rejects.toThrow();
    await h.db.execute(sql`alter table account_settings_away rename to account_settings`);
    const row = (await h.db.select().from(authThrottle).where(eq(authThrottle.key, `notice:factor:${user.userId}`)))[0];
    expect(row?.failures, "the notice was claimed and then stranded").toBe(1);
    expect(await h.svc.drainSecurityNotices(h.ctx(""))).toEqual({ sent: 1, dropped: 0, failed: 0 });
    expect(spy.sent.filter((s) => s.template === "security_notice").map((s) => s.to)).toEqual(["stranded@x.example"]);
  }, 60_000);
});

describe("a mail about a sign-in from a new device or network", () => {
  const FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; rv:140.0) Gecko/20100101 Firefox/140.0 <b>x</b>";
  const signInAt = async (h: H, email: string, password: string, secret: string, ip: string) => {
    const step = await h.svc.login(h.ctx(ip), { email, password });
    if (step.status !== "twofa_required") throw new Error("expected a second factor");
    await h.svc.totpVerify(h.ctx(ip), {
      loginToken: step.loginToken, code: generateSync({ secret, epoch: h.clock.now().getTime() / 1000 }),
    });
  };
  const signIn = async (h: H, email: string, secret: string, extra: Partial<ServiceContext> & { ip: string; kind?: string }) => {
    const { ip, kind, ...rest } = extra;
    h.clock.advance(31_000);
    const code = generateSync({ secret, epoch: h.clock.now().getTime() / 1000 });
    const step = await h.svc.login(h.ctx(ip), { email, password: PASSWORD });
    if (step.status !== "twofa_required") throw new Error("expected a second factor");
    return h.svc.totpVerify(h.ctx(ip, rest), { loginToken: step.loginToken, code, ...(kind ? { kind } : {}) });
  };

  it("goes once per new sign-in in the person's language, never for the first, a known one or with the switch off", async () => {
    const spy = new SpyMailer();
    const h = await harness({}, spy);
    const told = async () => {
      await h.svc.drainSecurityNotices(h.ctx(""));
      return spy.sent.splice(0).filter((s) => s.template === "new_device_signin");
    };
    const email = "traveller@x.example";
    h.deps.newDeviceMail = true;
    const user = await register(h, email);
    const enrolment = await h.svc.login(h.ctx("10.7.0.8"), { email, password: PASSWORD });
    if (enrolment.status !== "enrollment") throw new Error("expected enrollment");
    const half = await resolveSession(bindDb(h.db, { account: null }), enrolment.enrollmentToken, h.clock.now());
    const own = h.ctx("10.7.0.8", { userId: user.userId, accountId: user.accountId, sessionId: half!.sessionId });
    const { secret } = await h.svc.totpEnroll(own);
    await h.svc.totpActivate(own, { code: generateSync({ secret, epoch: h.clock.now().getTime() / 1000 }) });
    expect(await told(), "the account's first sign-in is no news").toEqual([]);

    await h.db.insert(accountSettings).values({ accountId: user.accountId, locale: "de" })
      .onConflictDoUpdate({ target: accountSettings.accountId, set: { locale: "de" } });
    const first = await signIn(h, email, secret, { ip: "10.7.0.1", userAgent: FIREFOX });
    const [mail, ...more] = await told();
    expect(more).toEqual([]);
    expect(mail).toMatchObject({
      to: email, data: { device: "Firefox, Windows", ip: "10.7.0.1", locale: "de", devicesUrl: "https://ohmail.app/#/settings/devices" },
    });
    expect(await told(), "one sign-in, one mail").toEqual([]);

    await signIn(h, email, secret, { ip: "10.7.0.1", userAgent: FIREFOX });
    await signIn(h, email, secret, { ip: "10.7.0.2", supersedes: first.tokens!.accessToken });
    expect(await told(), "a known network, or a browser signing in again").toEqual([]);

    await signIn(h, email, secret, { ip: "10.7.0.1", kind: "desktop-linux" });
    expect((await told()).map((m) => (m.data as { device: string }).device)).toEqual(["ohmail for Linux"]);

    h.deps.newDeviceMail = false;
    await signIn(h, email, secret, { ip: "10.7.0.9" });
    expect(await told()).toEqual([]);
  }, 60_000);

  /** A person with a second factor, signed in with a browser at `10.6.0.1`. */
  async function person(email: string) {
    const spy = new SpyMailer();
    const h = await harness({ maxFactorFailuresPerDay: 3 }, spy);
    h.deps.newDeviceMail = true;
    const told = async () => {
      const drained = await h.svc.drainSecurityNotices(h.ctx(""));
      return { drained, mails: spy.sent.splice(0) };
    };
    const user = await register(h, email);
    const enrolment = await h.svc.login(h.ctx("10.6.0.1"), { email, password: PASSWORD });
    if (enrolment.status !== "enrollment") throw new Error("expected enrollment");
    const half = await resolveSession(bindDb(h.db, { account: null }), enrolment.enrollmentToken, h.clock.now());
    const own = h.ctx("10.6.0.1", { userId: user.userId, accountId: user.accountId, sessionId: half!.sessionId });
    const { secret } = await h.svc.totpEnroll(own);
    const made = await h.svc.totpActivate(own, { code: generateSync({ secret, epoch: h.clock.now().getTime() / 1000 }) });
    const [row] = await h.db.select({ id: sessions.id }).from(refreshTokens)
      .innerJoin(sessions, eq(sessions.familyId, refreshTokens.familyId))
      .where(eq(refreshTokens.tokenHash, hashToken(made.session!.tokens!.refreshToken)));
    const here = () => h.ctx("10.6.0.1", { userId: user.userId, accountId: user.accountId, sessionId: row!.id });
    return { h, told, secret, here, email };
  }

  it("mails about new sign-ins use up no warning, and a warning over its allowance comes later", async () => {
    const { h, told, secret, here, email } = await person("mover@x.example");
    await h.db.update(users).set({ emailVerifiedAt: h.clock.now() }).where(eq(users.id, here().userId!));
    for (let i = 1; i <= 6; i++) await signIn(h, email, secret, { ip: `10.6.1.${i}`, userAgent: FIREFOX });
    const moved = await told();
    expect(moved.mails.map((m) => m.template), "five an hour, the sixth says nothing new").toEqual(Array(5).fill("new_device_signin"));
    expect(moved.drained).toEqual({ sent: 5, dropped: 1, failed: 0 });

    await h.svc.changePassword(here(), { currentPassword: PASSWORD, newPassword: "another-long-password" });
    expect((await told()).mails.map((m) => m.data)).toMatchObject([{ kind: "password_changed" }]);

    // Five warnings are out within the hour, then a second factor is refused until it locks.
    const mail = h.deps.mail as MailService;
    for (let i = 0; i < 4; i++) await mail.sendSecurityNotice(here(), { to: email, kind: "password_changed", at: h.clock.now() });
    await told();
    const step = await h.svc.login(h.ctx("10.6.2.1"), { email, password: "another-long-password" });
    if (step.status !== "twofa_required") throw new Error("expected a second factor");
    for (let i = 0; i < 4; i++) {
      await h.svc.totpVerify(h.ctx("10.6.2.1"), { loginToken: step.loginToken, code: "000000" }).catch(() => undefined);
    }
    const held = await told();
    expect(held.mails, "the allowance is spent").toEqual([]);
    expect(held.drained, "a warning nobody got was counted as sent").toMatchObject({ sent: 0, failed: 1 });
    h.clock.advance(61 * 60_000);
    expect((await told()).mails.map((m) => m.data)).toMatchObject([{ kind: "factor_refused" }]);
    expect((await told()).mails, "once").toEqual([]);
  }, 60_000);

  it.each(["other browsers", "everywhere", "new password"] as const)(
    "a browser that was signed out from another place is told when it comes back: %s",
    async (how) => {
      const { h, told, secret, here, email } = await person("two@x.example");
      let password = PASSWORD;
      const there = async () => {
        h.clock.advance(31_000);
        const step = await h.svc.login(h.ctx("10.6.3.1"), { email, password });
        if (step.status !== "twofa_required") throw new Error("expected a second factor");
        await h.svc.totpVerify(h.ctx("10.6.3.1"), {
          loginToken: step.loginToken, code: generateSync({ secret, epoch: h.clock.now().getTime() / 1000 }),
        });
        return (await told()).mails.filter((m) => m.template === "new_device_signin").length;
      };
      expect(await there(), "a new network").toBe(1);
      expect(await there(), "a known one").toBe(0);
      if (how === "other browsers") expect((await h.svc.revokeWebSessions(here())).revoked).toBeGreaterThan(0);
      else if (how === "everywhere") await h.svc.logout(here(), { allDevices: true });
      else {
        password = "another-long-password";
        await h.svc.changePassword(here(), { currentPassword: PASSWORD, newPassword: password });
      }
      await told();
      expect(await there(), how).toBe(1);
      expect(await there(), "known again").toBe(0);
      // The place that asked may hold a second browser: its next sign-in is told too, once.
      for (const mails of [1, 0]) {
        h.clock.advance(31_000);
        await signInAt(h, email, password, secret, "10.6.0.1");
        expect((await told()).mails).toHaveLength(mails);
      }
    },
    60_000,
  );

  it("a browser renewing itself behind the same network does not spend the other one's mail", async () => {
    const { h, told, secret, here, email } = await person("shared@x.example");
    const enter = async (extra: Partial<ServiceContext> = {}) => {
      h.clock.advance(31_000);
      const step = await h.svc.login(h.ctx("10.6.0.1"), { email, password: PASSWORD });
      if (step.status !== "twofa_required") throw new Error("expected a second factor");
      const made = await h.svc.totpVerify(h.ctx("10.6.0.1", extra), {
        loginToken: step.loginToken, code: generateSync({ secret, epoch: h.clock.now().getTime() / 1000 }),
      });
      return { token: made.tokens!.accessToken, mails: (await told()).mails.filter((m) => m.template === "new_device_signin").length };
    };
    const kept = await enter();
    const mine = await resolveSession(bindDb(h.db, { account: null }), kept.token, h.clock.now());
    await enter();
    await h.svc.revokeWebSessions(h.ctx("10.6.0.1", { userId: here().userId, accountId: here().accountId, sessionId: mine!.sessionId }));
    expect((await enter({ supersedes: kept.token })).mails, "a browser signing in again is no news").toBe(0);
    expect((await enter()).mails, "its return spent the mail about the other browser").toBe(1);
    expect((await enter()).mails, "once").toBe(0);
  }, 60_000);

  it("a closed account is told nothing, and a deletion in between leaves no trace of it", async () => {
    const { h, told, here, email } = await person("leaving@x.example");
    const { accountId, userId } = here();
    const mail = h.deps.mail as MailService;
    for (let i = 0; i < 5; i++) await mail.sendSecurityNotice(here(), { to: email, kind: "factor_refused", at: h.clock.now() });
    await told();
    const owed = () => h.db.select({ key: authThrottle.key }).from(authThrottle).where(like(authThrottle.key, "notice:password:%"));
    await h.svc.changePassword(here(), { currentPassword: PASSWORD, newPassword: "another-long-password" });
    expect(await owed(), "the premise: the warning waits").toHaveLength(1);
    // Closed, and its rows still there: a large account goes in steps.
    await h.db.update(accounts).set({ erasedAt: h.clock.now() }).where(eq(accounts.id, accountId));
    h.clock.advance(61 * 60_000);
    const drained = await told();
    expect(drained.mails, "a closed account was asked to reset its password").toEqual([]);
    expect(drained.drained).toMatchObject({ dropped: 1, failed: 0 });
    // It closes after the drain read the person and before the drain claims the warning.
    await h.db.delete(authThrottle);
    await h.db.update(accounts).set({ erasedAt: null }).where(eq(accounts.id, accountId));
    for (let i = 0; i < 5; i++) await mail.sendSecurityNotice(here(), { to: email, kind: "factor_refused", at: h.clock.now() });
    await told();
    const at = h.clock.now();
    const door = h.svc as unknown as {
      sendPasswordChangedNotice(c: ServiceContext, w: { id: string; email: string }, at: Date): Promise<void>;
      inTransaction(...args: unknown[]): Promise<unknown>;
    };
    await door.sendPasswordChangedNotice(here(), { id: userId!, email }, at);
    expect(await owed(), "the premise: the warning waits again").toHaveLength(1);
    h.clock.advance(61 * 60_000);
    const open = door.inTransaction.bind(h.svc);
    const claims = vi.spyOn(door, "inTransaction").mockImplementationOnce(async (...args) => {
      await h.db.update(accounts).set({ erasedAt: h.clock.now() }).where(eq(accounts.id, accountId));
      return open(...args);
    });
    const late = await told();
    expect(claims).toHaveBeenCalledTimes(1);
    claims.mockRestore();
    expect(late.mails, "the account closed under the drain and was mailed").toEqual([]);
    expect(late.drained).toMatchObject({ sent: 0, dropped: 1, failed: 0 });
    // The account closes between the refusal and the record.
    await h.db.delete(authThrottle);
    await h.db.update(accounts).set({ erasedAt: null }).where(eq(accounts.id, accountId));
    const send = vi.spyOn(mail, "sendSecurityNotice").mockImplementationOnce(async () => {
      await h.db.update(accounts).set({ erasedAt: h.clock.now() }).where(eq(accounts.id, accountId));
      return { status: "skipped", reason: "rate_limited" };
    });
    await door.sendPasswordChangedNotice(here(), { id: userId!, email }, h.clock.now());
    expect(send).toHaveBeenCalledTimes(1);
    expect(await owed(), "the ids of a deleted account were written again").toEqual([]);
  }, 60_000);

  it("a sign-out of the other browsers locks nobody out: their networks still pass the ceiling", async () => {
    const { h, secret, here, email } = await person("held@x.example");
    h.clock.advance(31_000);
    await signInAt(h, email, PASSWORD, secret, "10.6.4.1");
    await h.svc.revokeWebSessions(here());
    const keys = throttleKeysFor(h.deps.keyProvider);
    const now = new Date();
    await h.db.insert(authThrottle).values({
      key: `pwa:${keys.address(email)}`, failures: 500, windowStartedAt: now, updatedAt: now,
      lockedUntil: new Date(now.getTime() + 600_000),
    }).onConflictDoUpdate({ target: authThrottle.key, set: { failures: 500, windowStartedAt: now, lockedUntil: new Date(now.getTime() + 600_000) } });
    expect(await attempt(h, "10.6.4.9", email, PASSWORD), "the premise: the ceiling stands").toBe("sign_in_slowed");
    expect(await attempt(h, "10.6.4.1", email, PASSWORD), "a sign-out took the place's protection").toBe("ok");
  }, 60_000);

  it("a changed password is told also when the hour's mails are spent, and once", async () => {
    const { h, told, here, email } = await person("full@x.example");
    const mail = h.deps.mail as MailService;
    for (let i = 0; i < 5; i++) await mail.sendSecurityNotice(here(), { to: email, kind: "factor_refused", at: h.clock.now() });
    await told();
    await h.svc.changePassword(here(), { currentPassword: PASSWORD, newPassword: "another-long-password" });
    expect((await told()).mails, "the premise: the hour is full").toEqual([]);
    h.clock.advance(61 * 60_000);
    expect((await told()).mails.map((m) => m.data)).toMatchObject([{ kind: "password_changed" }]);
    h.clock.advance(61 * 60_000);
    expect((await told()).mails, "once").toEqual([]);
  }, 60_000);

  /** A desktop app signed in, and the marker it keeps after its session ends. */
  async function desktop() {
    const spy = new SpyMailer();
    const h = await harness({}, spy);
    h.deps.newDeviceMail = true;
    const told = async () => {
      await h.svc.drainSecurityNotices(h.ctx(""));
      return spy.sent.splice(0).filter((s) => s.template === "new_device_signin").length;
    };
    const email = "desk@x.example";
    const user = await register(h, email);
    const enrolment = await h.svc.login(h.ctx("10.8.0.1"), { email, password: PASSWORD });
    if (enrolment.status !== "enrollment") throw new Error("expected enrollment");
    const half = await resolveSession(bindDb(h.db, { account: null }), enrolment.enrollmentToken, h.clock.now());
    const who = { userId: user.userId, accountId: user.accountId };
    const own = h.ctx("10.8.0.1", { ...who, sessionId: half!.sessionId });
    const { secret } = await h.svc.totpEnroll(own);
    const browser = await h.svc.totpActivate(own, { code: generateSync({ secret, epoch: h.clock.now().getTime() / 1000 }) });
    const sessionOf = async (refreshToken: string) => (await h.db.select({ id: sessions.id, deviceId: sessions.deviceId })
      .from(refreshTokens).innerJoin(sessions, eq(sessions.familyId, refreshTokens.familyId))
      .where(eq(refreshTokens.tokenHash, hashToken(refreshToken))))[0]!;
    const as = async (refreshToken: string) => h.ctx("10.8.0.1", { ...who, sessionId: (await sessionOf(refreshToken)).id });
    const open = async (marker?: string, password = PASSWORD, key = secret) => {
      h.clock.advance(31_000);
      const step = await h.svc.login(h.ctx("10.8.0.1"), { email, password });
      if (step.status !== "twofa_required") throw new Error("expected a second factor");
      const code = generateSync({ secret: key, epoch: h.clock.now().getTime() / 1000 });
      const made = await h.svc.totpVerify(h.ctx("10.8.0.1", marker ? { supersedesInstall: marker } : {}), {
        loginToken: step.loginToken, code, kind: "desktop-linux",
      });
      return made.tokens!.refreshToken;
    };
    const app = await open();
    expect(await told(), "the app's first sign-in").toBe(1);
    return { h, told, open, app, as, sessionOf, browser: await as(browser.session!.tokens!.refreshToken), secret };
  }
  const DAY = 24 * 3_600_000;

  it.each([
    ["the same day", 0, 0],
    ["on day 40, after the clean-up of ended sessions", 40, 0],
    ["on day 91", 91, 1],
  ])("an app that signed itself out comes back %s", async (_, days, mails) => {
    for (const way of ["session", "token"] as const) {
      const { h, told, open, app, as, sessionOf } = await desktop();
      if (way === "session") await h.svc.logout(await as(app));
      else await h.svc.logout(h.ctx("10.8.0.1"), { refreshToken: app });
      h.clock.advance(days * DAY);
      await pruneAuthThrottle(h.db, h.clock.now());
      await pruneSignInRecords(h.db, h.clock.now(), { retentionMs: SIGN_IN_RECORD_RETENTION_MS });
      if (days > 30) expect(await sessionOf(app), "the clean-up took the session").toBeUndefined();
      const back = await open(hashToken(app));
      expect(await told(), way).toBe(mails);
      // The marker is used up: whoever copied it cannot sign in unseen with it.
      await h.svc.logout(h.ctx("10.8.0.1"), { refreshToken: back });
      await open(hashToken(app));
      expect(await told(), "the old marker once more").toBe(1);
    }
  }, 120_000);

  it.each(["take-back", "sign out all", "new password", "stolen token", "factor removed", "password reset"] as const)(
    "an app that somebody else signed out is told when it comes back: %s",
    async (how) => {
      const desk = await desktop();
      const { h, told, open, sessionOf, browser } = desk;
      let { app, secret } = desk;
      let password = PASSWORD;
      if (how === "take-back") {
        await h.svc.revokeDevice(browser, (await sessionOf(app)).deviceId!, { requireStepUp: false });
      } else if (how === "sign out all") {
        await h.svc.logout(browser, { allDevices: true });
      } else if (how === "new password") {
        password = "another-long-password";
        await h.svc.changePassword(browser, { currentPassword: PASSWORD, newPassword: password });
      } else if (how === "stolen token") {
        h.clock.advance(3_600_000);
        await h.svc.refresh(h.ctx("10.8.0.1"), { refreshToken: app });
        h.clock.advance(3_600_000);
        await expect(h.svc.refresh(h.ctx("10.8.0.66"), { refreshToken: app })).rejects.toBeTruthy();
      } else if (how === "factor removed") {
        const passkey = new SoftwareAuthenticator();
        const { options } = await h.svc.webauthnRegisterOptions(browser);
        const { challenge } = options as { challenge: string };
        const credential = passkey.register({ rpID: "localhost", challenge, origin: "http://localhost:3000" });
        await h.svc.webauthnRegisterVerify(browser, { credential, label: "Laptop" });
        app = await open(hashToken(app));
        await told();
        await h.svc.totpRemove(browser);
        ({ secret } = await h.svc.totpEnroll(browser));
        await h.svc.totpActivate(browser, { code: generateSync({ secret, epoch: h.clock.now().getTime() / 1000 }) });
      } else {
        password = "a-password-after-the-reset";
        await h.db.insert(loginTokens).values({
          ...{ userId: browser.userId!, accountId: browser.accountId, methods: [] }, purpose: "password_reset",
          tokenHash: hashToken("reset-link"), createdAt: h.clock.now(), expiresAt: new Date(h.clock.now().getTime() + 60_000),
        });
        await h.svc.completePasswordReset(h.ctx("10.8.0.1"), { token: "reset-link", password });
      }
      // Ending a session that is over already leaves no note either.
      await h.svc.logout(h.ctx("10.8.0.1"), { refreshToken: app }).catch(() => undefined);
      await open(hashToken(app), password, secret);
      expect(await told(), how).toBe(1);
    },
    60_000,
  );
});

describe("the keyer", () => {
  it("is hex, keyed by the KEK subkey, and a rotation re-keys", () => {
    const a = throttleKeysFor(makeTestAuthDeps().keyProvider);
    expect(a.address("x@y.z")).toMatch(/^[0-9a-f]{32}$/);
    expect(a.address("x@y.z")).not.toBe(a.client("x@y.z"));
    const other = makeTestAuthDeps();
    (other as { keyProvider: unknown }).keyProvider = { ...other.keyProvider, deriveSubkey: () => Buffer.alloc(32, 9) };
    expect(throttleKeysFor(other.keyProvider).address("x@y.z")).not.toBe(a.address("x@y.z"));
  }, 60_000);
});

describe("rehash on sign-in", () => {
  const legacy = async (password: string): Promise<string> => {
    const { randomBytes, scrypt } = await import("node:crypto");
    const { promisify } = await import("node:util");
    const salt = randomBytes(16);
    const d = (await promisify(scrypt)(password, salt, 64)) as Buffer;
    return `scrypt$64$${salt.toString("base64url")}$${d.toString("base64url")}`;
  };
  const credentialOf = async (h: H, userId: string) => {
    const { credentials } = await import("@trafficflow/db/cloud");
    return (await h.db.select().from(credentials).where(eq(credentials.userId, userId)))[0]!.passwordHash;
  };

  it("a sign-in on the original cost writes the current one, and the old password keeps working", async () => {
    const h = await harness();
    // The production hasher for this case: the test deps hash at a cheap cost on purpose.
    const { scryptHasher } = await import("../src/auth/crypto.js");
    (h.deps as { passwordHasher: unknown }).passwordHasher = scryptHasher;
    const user = await register(h, "legacy@x.example");
    const { credentials } = await import("@trafficflow/db/cloud");
    await h.db.update(credentials).set({ passwordHash: await legacy(PASSWORD) }).where(eq(credentials.userId, user.userId));
    expect(await attempt(h, "10.10.0.1", "legacy@x.example", PASSWORD)).toBe("ok");
    expect((await credentialOf(h, user.userId)).split("$")[4]).toBe("n17r8p1");
    expect(await attempt(h, "10.10.0.1", "legacy@x.example", PASSWORD)).toBe("ok");
  }, 60_000);

  it("a changed password hash is preserved and the earlier credential is refused", async () => {
    const h = await harness();
    const user = await register(h, "moved@x.example");
    const { credentials } = await import("@trafficflow/db/cloud");
    const old = await legacy(PASSWORD);
    await h.db.update(credentials).set({ passwordHash: old }).where(eq(credentials.userId, user.userId));
    const verify = h.deps.passwordHasher.verify.bind(h.deps.passwordHasher);
    h.deps.passwordHasher.verify = async (p, s) => {
      const ok = await verify(p, s);
      await h.db.update(credentials).set({ passwordHash: "displaced-row-password-hash" }).where(eq(credentials.userId, user.userId));
      return ok;
    };
    expect(await attempt(h, "10.10.0.2", "moved@x.example", PASSWORD)).toBe("credential_refused");
    expect(await credentialOf(h, user.userId)).toBe("displaced-row-password-hash");
  }, 60_000);
});
