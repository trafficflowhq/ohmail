/* @postpush: alone — runAccountLifecyclePass sweeps every account due for erasure in the database,
 * so its window is deployment-wide whatever the assertions below scope. */
import { runtimePg } from "../../../test/support/runtime-pg.js";
import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import boundaries from "./fixtures/trial-boundaries.json" with { type: "json" };
import { bridgeTx } from "../src/context.js";
import { erasureDue } from "../src/account-lifecycle-pass.js";
import { and, eq, sql } from "drizzle-orm";
import {
  accounts,
  accountSettings,
  users,
  mailboxes,
  closedSetValue,
  ClosedSetViolation,
  bindDb,
  parkedAccountsOf,
} from "@trafficflow/db";
import {
  invites,
  authEvents,
  accountClosures,
  pruneAuthEvents,
  AUTH_EVENTS_RETENTION_MS,
  accountLifecycleNotices,
  makeEntitlementsClient,
  passRosterFor,
  ACCESS_TTL_MS,
} from "@trafficflow/db/cloud";
import type { EntitlementsFetch } from "@trafficflow/db/cloud";
import { realPgAvailable } from "@trafficflow/db/testing";
import type { AccessLifecycle, AccessTrial, AccessVerdict } from "@trafficflow/db";
import { runAccountLifecyclePass, eraseOneDueAccount, eraseRequestedAccount } from "../src/index.js";
import type { AccountLifecyclePassDeps, AccountLifecyclePassResult } from "../src/index.js";

/**
 * THE NIGHTLY LIFECYCLE PASS ON REAL POSTGRES (cloud 0040) — the three properties PGlite says
 * nothing about: the notices PRIMARY KEY as the idempotency (a re-run's `ON CONFLICT DO NOTHING`
 * against a real conflict), `deleteAccount` running inside the erase door over the real FK graph, and
 * the erasure's own idempotency by `accounts.erased_at`. Everything is scoped to accounts this
 * file creates on its own Postgres server.
 *
 * Mail 0124's member rides along at the end: `account_closed` admitted, and what is no reason
 * word refused on the REAL constraint (a shape since mail 0202), which `closed-set-parity` can
 * only read as text; a word of the right shape that is no member is the write door's to refuse.
 */

const PG_UP = await realPgAvailable();

const api = runtimePg(PG_UP);
let db: typeof api.db;
beforeAll(() => {
  if (!PG_UP) return;
  db = api.fixtures;
});

async function runPass(deps: AccountLifecyclePassDeps) {
  const walk = bindDb(api.db, { account: null });
  return runAccountLifecyclePass(walk, { ...deps, roster: deps.roster ?? await passRosterFor(walk, "accounts") });
}

const NOW = new Date("2026-09-20T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;


async function seedAccount(): Promise<{ accountId: string; email: string }> {
  const [a] = await db.insert(accounts).values({ name: "wall-test" }).returning();
  const email = `wall-${randomUUID().slice(0, 8)}@wall.test`;
  await db.insert(users).values({ accountId: a!.id, email });
  return { accountId: a!.id, email };
}

/**
 * A closed lifecycle block anchored where the test says, from a program whose lifecycle went live
 * sixty days before NOW: every closure here is after its epoch, so the belt is slack under it.
 */
function closedLifecycle(over: Partial<AccessLifecycle> = {}): AccessLifecycle {
  return {
    state: "closed", closedReason: "trial_ended", trialEndsAt: null, graceUntil: null,
    closedAt: new Date(NOW.getTime() - 30 * DAY).toISOString(),
    erasureAt: new Date(NOW.getTime() + 10 * DAY).toISOString(),
    erasedAt: null, formerlyPaid: false,
    lifecycleEpoch: new Date(NOW.getTime() - 60 * DAY).toISOString(), ...over,
  };
}

/** A port whose lifecycle answers come from the map; everything else is open. */
function fakePort(byAccount: Map<string, AccessLifecycle>): {
  port: AccountLifecyclePassDeps["port"]; released: string[];
} {
  const released: string[] = [];
  const access = async (accountId: string): Promise<AccessVerdict> => {
    const lc = byAccount.get(accountId);
    if (!lc) return { ok: true, limits: { mailboxes: null, storageBytes: null, canAddMailbox: true, aiEnabled: true } };
    return lc.state === "closed" || lc.state === "erased"
      ? { ok: false, reason: "payment_required", lifecycle: lc }
      : { ok: true, limits: { mailboxes: null, storageBytes: null, canAddMailbox: true, aiEnabled: true }, lifecycle: lc };
  };
  return {
    released,
    port: {
      accessOrFault: access,
      releaseAccount: async (accountId) => { released.push(accountId); return "cancelled"; },
    },
  };
}

function fakeMail(status: "sent" | "failed" | "skipped" = "sent", delayMs = 0) {
  const sent: Array<{
    to: string; kind: string; locale: string; anchor: string; erasureAt: string | null; noMailbox?: boolean;
    trialEnded?: string | null;
  }> = [];
  return {
    sent,
    mail: {
      sendLifecycleNotice: async (
        _ctx: unknown,
        input: {
          to: string; kind: string; locale: string; anchor: Date; erasureAt: Date | null; noMailbox?: boolean;
          trialEnded?: Date | null;
        },
      ) => {
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        sent.push({
          to: input.to, kind: input.kind, locale: input.locale, anchor: input.anchor.toISOString(),
          erasureAt: input.erasureAt?.toISOString() ?? null, noMailbox: input.noMailbox,
          trialEnded: input.trialEnded?.toISOString() ?? null,
        });
        return { status };
      },
      sendConnectReminder: async (_ctx: unknown, input: { to: string; locale: string; anchor: Date }) => {
        sent.push({
          to: input.to, kind: "connect_reminder", locale: input.locale, anchor: input.anchor.toISOString(), erasureAt: null,
        });
        return { status };
      },
    } as unknown as AccountLifecyclePassDeps["mail"],
  };
}

/** The erasure-week warning as the pass records a delivered one, a week before the plane's date. */
async function warned(accountId: string, lc: AccessLifecycle): Promise<void> {
  const anchor = new Date(lc.erasureAt!);
  const at = new Date(anchor.getTime() - 7 * DAY);
  await db.insert(accountLifecycleNotices).values({ accountId, kind: "erasure_week", anchor, sentAt: at, deliveredAt: at });
}

/** The account's notice rows, oldest anchor first. */
const noticesOf = async (accountId: string) => (await db.select().from(accountLifecycleNotices)
  .where(eq(accountLifecycleNotices.accountId, accountId))).sort((a, b) => a.anchor.getTime() - b.anchor.getTime());

/**
 * What the driver does in one fire: the sweep, then the erase door once per account it named —
 * the sweep itself erases nothing. `erased` counts the door's erasures, as the sweep's used to.
 */
async function sweepThenErase(deps: AccountLifecyclePassDeps): Promise<AccountLifecyclePassResult & { erased: number }> {
  const r = await runPass(deps);
  let erased = 0;
  for (const id of r.erasureDue) if (await eraseRequestedAccount(bindDb(api.db, { account: null }), deps, id) === "erased") erased += 1;
  return { ...r, erased };
}

/** A logger that keeps the events it was handed, so a refusal can be read back. */
function fakeLog() {
  const events: Array<{
    level: string; event: string; accountId: unknown; epoch?: unknown; startedAt?: unknown; since?: unknown;
  }> = [];
  const at = (level: string) => (event: string, fields?: Record<string, unknown>) => {
    events.push({
      level, event, accountId: fields?.accountId, epoch: fields?.epoch, startedAt: fields?.startedAt, since: fields?.since,
    });
  };
  const log = {
    level: "info", child: () => log,
    debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error"),
  } as unknown as AccountLifecyclePassDeps["log"];
  return { events, log };
}

describe.skipIf(!PG_UP)("the nightly lifecycle pass on real Postgres", () => {
  it("runs the scheduled pass without permission to bypass account policies", async () => {
    const [role] = await bindDb(api.db, { account: null }).execute(sql`
      select current_user = 'ohmail_api' and not rolsuper and not rolbypassrls as restricted
      from pg_roles where rolname = current_user`);
    expect(role?.restricted).toBe(true);
  });

  it("a closed account with a FUTURE erasure gets its notice ONCE and loses nothing", async () => {
    const { accountId, email } = await seedAccount();
    const lc = closedLifecycle();
    const { port } = fakePort(new Map([[accountId, lc]]));
    const m1 = fakeMail();

    const r1 = await sweepThenErase({ port, mail: m1.mail, now: () => NOW });
    expect(m1.sent.filter((s) => s.to === email && s.kind === "closed")).toHaveLength(1);
    expect(r1.erased, "a future erasureAt must delete NOTHING").toBe(0);
    const [a] = await db.select().from(accounts).where(eq(accounts.id, accountId));
    expect(a!.erasedAt).toBeNull();
    const rows = await db.select().from(accountLifecycleNotices)
      .where(eq(accountLifecycleNotices.accountId, accountId));
    expect(rows.map((r) => r.kind)).toEqual(["closed"]);

    // THE PK CONFLICT, on the real constraint: the second run inserts nothing and mails nobody.
    const m2 = fakeMail();
    await sweepThenErase({ port, mail: m2.mail, now: () => NOW });
    expect(m2.sent.filter((s) => s.to === email)).toHaveLength(0);

    // A NEW closure is a NEW anchor — its own notice, not a duplicate of the old one.
    const again = closedLifecycle({ closedAt: new Date(NOW.getTime() - 1 * DAY).toISOString() });
    const { port: port2 } = fakePort(new Map([[accountId, again]]));
    const m3 = fakeMail();
    await sweepThenErase({ port: port2, mail: m3.mail, now: () => NOW });
    expect(m3.sent.filter((s) => s.to === email && s.kind === "closed")).toHaveLength(1);
  });

  it("a SUSPENDED closure owes NO notice, beside a subscription end that owes exactly one", async () => {
    const held = await seedAccount();
    const ended = await seedAccount();
    // The shape the plane actually answers with: `erasureAt` is null while suspended — an
    // operator hold is not a departure, so no retention clock runs and nothing is erased.
    const { port } = fakePort(new Map([
      [held.accountId, closedLifecycle({ closedReason: "suspended", erasureAt: null })],
      [ended.accountId, closedLifecycle({ closedReason: "trial_ended" })],
    ]));
    const m = fakeMail();
    const r = await sweepThenErase({ port, mail: m.mail, now: () => NOW });

    expect(m.sent.filter((s) => s.to === held.email),
      "an operator hold is communicated by the operator, never by a 'subscribe again' mail").toHaveLength(0);
    expect(await db.select().from(accountLifecycleNotices)
      .where(eq(accountLifecycleNotices.accountId, held.accountId)),
      "and no claim row is written for a notice that must not exist").toHaveLength(0);

    // THE POSITIVE ARM, unchanged: a subscription that ended still gets its one notice.
    expect(m.sent.filter((s) => s.to === ended.email && s.kind === "closed")).toHaveLength(1);

    // AND a hold is not an erasure: the pass deletes nothing while staff hold the account.
    expect(r.erased).toBe(0);
    const [a] = await db.select().from(accounts).where(eq(accounts.id, held.accountId));
    expect(a!.erasedAt).toBeNull();
    expect(await db.select().from(users).where(eq(users.accountId, held.accountId))).toHaveLength(1);
  });

  it("a trial with no mailbox gets the no-mailbox notice and one with a mailbox today's, each once", async () => {
    const bare = await seedAccount();
    const kept = await seedAccount();
    await db.insert(mailboxes).values({
      accountId: kept.accountId, provider: "imap", address: `kept-${randomUUID().slice(0, 8)}@wall.test`,
    });
    const trial: AccessLifecycle = {
      state: "trialing", closedReason: null, trialEndsAt: new Date(NOW.getTime() + DAY).toISOString(),
      graceUntil: null, closedAt: null, erasureAt: null, erasedAt: null, formerlyPaid: false,
    };
    const { port } = fakePort(new Map([[bare.accountId, trial], [kept.accountId, trial]]));
    const mine = (m: ReturnType<typeof fakeMail>) => m.sent.filter((s) => s.to === bare.email || s.to === kept.email)
      .map((s) => ({ to: s.to, kind: s.kind, noMailbox: s.noMailbox }));
    const m1 = fakeMail();
    await sweepThenErase({ port, mail: m1.mail, now: () => NOW });
    expect(mine(m1)).toEqual(expect.arrayContaining([
      { to: bare.email, kind: "trial_two_days", noMailbox: true },
      { to: kept.email, kind: "trial_two_days", noMailbox: false },
    ]));
    expect(mine(m1)).toHaveLength(2);
    const m2 = fakeMail();
    await sweepThenErase({ port, mail: m2.mail, now: () => NOW });
    expect(mine(m2), "one mail per account per kind").toEqual([]);
  });

  it("the erasure-week notice arrives inside the window, anchored on the plane's own instant", async () => {
    const { accountId, email } = await seedAccount();
    const erasureAt = new Date(NOW.getTime() + 5 * DAY).toISOString();
    const lc = closedLifecycle({ erasureAt });
    const { port } = fakePort(new Map([[accountId, lc]]));
    const m = fakeMail();
    await sweepThenErase({ port, mail: m.mail, now: () => NOW });
    const week = m.sent.filter((s) => s.to === email && s.kind === "erasure_week");
    expect(week).toHaveLength(1);
    expect(week[0]!.anchor).toBe(erasureAt);
  });

  it("erasure runs ONCE the anchor plus a day of slack has passed — through deleteAccount, idempotent by erased_at", async () => {
    const { accountId } = await seedAccount();
    // Past retention AND past the slack: erasureAt two days ago.
    const lc = closedLifecycle({
      closedAt: new Date(NOW.getTime() - 32 * DAY).toISOString(),
      erasureAt: new Date(NOW.getTime() - 2 * DAY).toISOString(),
    });
    const { port, released } = fakePort(new Map([[accountId, lc]]));
    // The week's warning went out on time; without it the door holds (the cases below).
    await warned(accountId, lc);
    const r1 = await sweepThenErase({ port, mail: null, now: () => NOW });
    expect(r1.erased).toBe(1);
    expect(released, "the money is stopped through the port, before the delete").toEqual([accountId]);
    const [a] = await db.select().from(accounts).where(eq(accounts.id, accountId));
    expect(a!.erasedAt).not.toBeNull();
    expect(await db.select().from(users).where(eq(users.accountId, accountId)),
      "deleteAccount ran: the users are gone").toHaveLength(0);

    // THE SECOND RUN IS ZERO: `erased_at` non-null keeps the account out of the iteration.
    const r2 = await sweepThenErase({ port, mail: null, now: () => NOW });
    expect(r2.erased).toBe(0);
    expect(released).toHaveLength(1);
  });

  it("a reactivation between the two reads keeps the account — the verdict is re-read at the door", async () => {
    const { accountId } = await seedAccount();
    const due = closedLifecycle({
      closedAt: new Date(NOW.getTime() - 32 * DAY).toISOString(),
      erasureAt: new Date(NOW.getTime() - 2 * DAY).toISOString(),
    });
    const open = { mailboxes: null, storageBytes: null, canAddMailbox: true, aiEnabled: true };
    // Erase-due on the page's read, ACTIVE on the next one: the person subscribed again in between.
    let reads = 0;
    const released: string[] = [];
    const read = async (id: string): Promise<AccessVerdict> => {
      if (id !== accountId) return { ok: true, limits: open };
      reads += 1;
      return reads === 1
        ? { ok: false, reason: "payment_required", lifecycle: due }
        : { ok: true, limits: open, lifecycle: {
            ...due, state: "active", closedReason: null, closedAt: null, erasureAt: null } };
    };
    const port: AccountLifecyclePassDeps["port"] = {
      accessOrFault: read,
      releaseAccount: async (id) => { released.push(id); return "cancelled"; },
    };

    const r = await sweepThenErase({ port, mail: null, now: () => NOW });
    // The product fact first: the data is still there. The read count is the mechanism behind it.
    expect(await db.select().from(users).where(eq(users.accountId, accountId)),
      "deleteAccount never ran — a person who subscribed again keeps their data").toHaveLength(1);
    const [a] = await db.select().from(accounts).where(eq(accounts.id, accountId));
    expect(a!.erasedAt).toBeNull();
    expect(r.erased).toBe(0);
    expect(released, "and they keep their subscription — a skip touches nothing").toEqual([]);
    expect(reads, "the verdict is read twice: once for the page, once at the erasure door").toBe(2);
  });

  it("a SUSPENDED account carrying an erasure date is REFUSED it, and the drift is reported", async () => {
    const held = await seedAccount();
    const ended = await seedAccount();
    const past = new Date(NOW.getTime() - 2 * DAY).toISOString();
    const closedLong = new Date(NOW.getTime() - 32 * DAY).toISOString();
    // The plane's contract keeps `erasureAt` null while suspended. This is that contract BROKEN:
    // erasure is irreversible, so the pass refuses it on its own rather than trusting the wire.
    const { port, released } = fakePort(new Map([
      [held.accountId, closedLifecycle({
        closedReason: "suspended", closedAt: closedLong, erasureAt: past })],
      [ended.accountId, closedLifecycle({ closedAt: closedLong, erasureAt: past })],
    ]));
    await warned(ended.accountId, closedLifecycle({ erasureAt: past }));
    const { events, log } = fakeLog();

    const r = await sweepThenErase({ port, mail: null, log, now: () => NOW });

    expect(await db.select().from(users).where(eq(users.accountId, held.accountId)),
      "an account an operator holds is never erased by this pass").toHaveLength(1);
    const [a] = await db.select().from(accounts).where(eq(accounts.id, held.accountId));
    expect(a!.erasedAt).toBeNull();
    expect(released, "and its subscription is not stopped either — only the other account's is")
      .toEqual([ended.accountId]);
    const refusals = events.filter((e) =>
      e.event === "account_erasure_refused_suspended" && e.accountId === held.accountId);
    expect(refusals, "the plane's drift is reported once per pass, never acted on").toHaveLength(1);

    // THE POSITIVE ARM: the same dates on a subscription end still erase, as they did before.
    expect(r.erased).toBe(1);
    expect(await db.select().from(users).where(eq(users.accountId, ended.accountId))).toHaveLength(0);
    expect(events.filter((e) => e.event === "account_erasure_refused_suspended"
      && e.accountId === ended.accountId)).toHaveLength(0);
  });

  it("a plane stating NO epoch erases nothing, and says so once per pass, not per account", async () => {
    const missing = await seedAccount();
    const nulled = await seedAccount();
    // The dates the erasure case above erases on; only the epoch differs — absent, then null.
    const due = closedLifecycle({
      closedAt: new Date(NOW.getTime() - 32 * DAY).toISOString(),
      erasureAt: new Date(NOW.getTime() - 2 * DAY).toISOString(),
    });
    const { lifecycleEpoch: _drop, ...noEpoch } = due;
    const { port, released } = fakePort(new Map([
      [missing.accountId, noEpoch as AccessLifecycle],
      [nulled.accountId, { ...due, lifecycleEpoch: null }],
    ]));

    for (const pass of [1, 2]) {
      const { events, log } = fakeLog();
      const r = await sweepThenErase({ port, mail: null, log, now: () => NOW });
      expect(r.erased, `pass ${pass}: nothing is erased on the word of a program without its floor`)
        .toBe(0);
      const said = events.filter((e) => e.event === "lifecycle_epoch_absent");
      expect(said, `pass ${pass}: one line for the pass, not one per account`).toHaveLength(1);
      expect(said[0]!.epoch).toBe("not_stated");
      expect(events.filter((e) => e.event === "account_erasure_refused_before_epoch")).toHaveLength(0);
    }
    expect(released, "and no subscription was stopped").toEqual([]);
    for (const { accountId } of [missing, nulled]) {
      expect(await db.select().from(users).where(eq(users.accountId, accountId))).toHaveLength(1);
      const [a] = await db.select().from(accounts).where(eq(accounts.id, accountId));
      expect(a!.erasedAt).toBeNull();
    }
  });

  it("a FUTURE erasure within the slack does not erase — the slack is load-bearing", async () => {
    const { accountId } = await seedAccount();
    // erasureAt twelve hours ago: past the anchor, INSIDE the day of slack.
    const lc = closedLifecycle({ erasureAt: new Date(NOW.getTime() - DAY / 2).toISOString() });
    const { port } = fakePort(new Map([[accountId, lc]]));
    const r = await sweepThenErase({ port, mail: null, now: () => NOW });
    expect(r.erased).toBe(0);
    const [a] = await db.select().from(accounts).where(eq(accounts.id, accountId));
    expect(a!.erasedAt).toBeNull();
  });

  it("a FAILED send hands the claim back, so the next run retries instead of losing the notice", async () => {
    const { accountId, email } = await seedAccount();
    const lc = closedLifecycle();
    const { port } = fakePort(new Map([[accountId, lc]]));
    const failing = fakeMail("failed");
    const r1 = await sweepThenErase({ port, mail: failing.mail, now: () => NOW });
    expect(r1.faults).toBeGreaterThan(0);
    expect(await db.select().from(accountLifecycleNotices)
      .where(and(eq(accountLifecycleNotices.accountId, accountId), eq(accountLifecycleNotices.kind, "closed"))),
      "the claim was handed back").toHaveLength(0);

    const m2 = fakeMail();
    await sweepThenErase({ port, mail: m2.mail, now: () => NOW });
    expect(m2.sent.filter((s) => s.to === email && s.kind === "closed")).toHaveLength(1);
  });

  it("no mailer ⇒ owed notices are reported and NOT claimed", async () => {
    const { accountId } = await seedAccount();
    const lc = closedLifecycle();
    const { port } = fakePort(new Map([[accountId, lc]]));
    const r = await sweepThenErase({ port, mail: null, now: () => NOW });
    expect(r.unmailable).toBeGreaterThan(0);
    expect(await db.select().from(accountLifecycleNotices)
      .where(eq(accountLifecycleNotices.accountId, accountId)),
      "a row must not say sent about a mail that never existed").toHaveLength(0);
  });

  it("the kind CHECK refuses a foreign word on the real constraint", async () => {
    const { accountId } = await seedAccount();
    await expect(db.insert(accountLifecycleNotices)
      .values({ accountId, kind: "spam_me" as never, anchor: NOW }))
      .rejects.toMatchObject({ code: "23514" });
  });

  it("mail 0124 and 0202: account_closed is admitted; the store refuses what is no reason word, the write door a stranger", async () => {
    const { accountId } = await seedAccount();
    const [mb] = await db.insert(mailboxes).values({
      accountId, provider: "imap", address: `chk-${randomUUID().slice(0, 8)}@wall.test`,
      syncBlockedReason: "account_closed",
    }).returning();
    expect(mb!.syncBlockedReason).toBe("account_closed");
    // Since mail 0202 the server's CHECK holds the column to a shape (one lower-case word), so a
    // line that is no reason word is refused by the catalog, on the real constraint.
    await expect(db.insert(mailboxes).values({
      accountId, provider: "imap", address: `chk2-${randomUUID().slice(0, 8)}@wall.test`,
      syncBlockedReason: "Account parked" as never,
    })).rejects.toMatchObject({ code: "23514" });
    // A word of the right shape that is no member is the write door's to refuse, on every store.
    expect(() => closedSetValue("mailboxes_sync_blocked_reason_shape", "account_parked")).toThrow(ClosedSetViolation);
    expect(closedSetValue("mailboxes_sync_blocked_reason_shape", "account_closed")).toBe("account_closed");
  });
});

/**
 * THE ERASURE DOOR THROUGH THE REAL CLIENT (2026-09-25). The fakes above answer every read alike,
 * which hid two things the client does: the door's re-read was a 60 s cache hit, and a read the
 * program did not answer returns the LAST verdict the client knew. An erasure acts only on an
 * answer the program gave at the door.
 */
type Answer = AccessLifecycle | "down";

/** A program answering this file's account from `answers` in turn, every other account open. */
function planeFor(accountId: string, answers: Answer[]) {
  const asked: string[] = [];
  const released: string[] = [];
  const open = { syncEnabled: true, canAddMailbox: true, aiEnabled: true, mailboxLimit: null, storageBytesLimit: null };
  const impl: EntitlementsFetch = async (url, init) => {
    const { accountId: id } = JSON.parse(init.body) as { accountId: string };
    if (new URL(url).pathname === "/v1/account/release") {
      released.push(id);
      return { status: 200, json: async () => ({ outcome: "cancelled" }) };
    }
    if (id !== accountId) return { status: 200, json: async () => ({ entitlements: open }) };
    const a = answers[Math.min(asked.length, answers.length - 1)]!;
    asked.push(id);
    if (a === "down") throw new TypeError("fetch failed");
    const closed = a.state === "closed" || a.state === "erased";
    return {
      status: 200,
      json: async () => ({
        entitlements: closed
          ? { ...open, syncEnabled: false, canAddMailbox: false, aiEnabled: false, reason: "trial_ended" }
          : open,
        lifecycle: a,
      }),
    };
  };
  return { impl, asked, released };
}

const clientOn = (impl: EntitlementsFetch, now: () => number) => makeEntitlementsClient({
  baseUrl: "https://e.example", secret: "x".repeat(24), fetchImpl: impl, now,
  onCallFault: () => { /* expected */ }, onContractFault: () => { /* not under test */ },
});

describe.skipIf(!PG_UP)("the erasure door, through the entitlements client", () => {
  const due = () => closedLifecycle({
    closedAt: new Date(NOW.getTime() - 32 * DAY).toISOString(),
    erasureAt: new Date(NOW.getTime() - 2 * DAY).toISOString(),
  });
  const kept = async (accountId: string) => {
    expect(await db.select().from(users).where(eq(users.accountId, accountId))).toHaveLength(1);
    const [a] = await db.select().from(accounts).where(eq(accounts.id, accountId));
    expect(a!.erasedAt).toBeNull();
  };

  it("a program that cannot answer at the door erases nothing, whatever the client last knew", async () => {
    const { accountId } = await seedAccount();
    const t = 1_000;
    // The page's read is answered, and the client holds that closed verdict FRESH; the door's
    // read is not answered.
    const plane = planeFor(accountId, [due(), "down"]);
    const port = clientOn(plane.impl, () => t);
    const { events, log } = fakeLog();
    const r = await sweepThenErase({ port, mail: null, now: () => NOW, log });
    await kept(accountId);
    expect(r.erased).toBe(0);
    expect(plane.released, "the subscription is untouched too").toEqual([]);
    expect(plane.asked, "one read answered for the page, one unanswered at the door").toHaveLength(2);
    expect(events.filter((e) => e.accountId === accountId).map((e) => e.event))
      .toContain("account_erasure_skipped_unanswered");
  });

  it("a program that cannot answer at the page erases nothing on the verdict the client remembers", async () => {
    const { accountId } = await seedAccount();
    let t = 1_000;
    const plane = planeFor(accountId, [due(), "down"]);
    const port = clientOn(plane.impl, () => t);
    await port.access(accountId);             // the closed verdict the client now holds
    t += ACCESS_TTL_MS + 1;
    const { events, log } = fakeLog();
    const r = await sweepThenErase({ port, mail: null, now: () => NOW, log });
    await kept(accountId);
    expect(r.erased).toBe(0);
    expect(plane.released, "the subscription is untouched too").toEqual([]);
    expect(events.filter((e) => e.accountId === accountId).map((e) => e.event),
      "the account is skipped at its first read, before any door").toEqual(["account_lifecycle_skipped_unanswered"]);
    expect(plane.asked, "the remembered read, then the page's unanswered one").toHaveLength(2);
  });

  it("a reactivation the client has not read yet keeps the account: the door asks the program", async () => {
    const { accountId } = await seedAccount();
    const t = 1_000;
    const active = { ...due(), state: "active" as const, closedReason: null, closedAt: null, erasureAt: null };
    const plane = planeFor(accountId, [due(), active]);
    const r = await sweepThenErase({
      port: clientOn(plane.impl, () => t), mail: null, now: () => NOW,
    });
    await kept(accountId);
    expect(r.erased).toBe(0);
    expect(plane.asked, "one read for the page, one at the door").toHaveLength(2);
    expect(plane.released).toEqual([]);
  });

  it("the control: a closed answer at the door still erases", async () => {
    const { accountId } = await seedAccount();
    const t = 1_000;
    const plane = planeFor(accountId, [due()]);
    await warned(accountId, due());
    const r = await sweepThenErase({
      port: clientOn(plane.impl, () => t), mail: null, now: () => NOW,
    });
    expect(await db.select().from(users).where(eq(users.accountId, accountId))).toHaveLength(0);
    expect(r.erased).toBe(1);
    expect(plane.released).toEqual([accountId]);
  });
});

/**
 * THE NOTICES ON AN ANSWER (2026-09-25). The page's read went through `access`, whose fault arm
 * answers the last verdict the client knew, so a program that could not answer let the pass mail
 * a closure or a trial end that may no longer stand. Every notice rests on a read the program
 * answered; a fault skips the account, and the next pass asks again.
 */
describe.skipIf(!PG_UP)("the lifecycle notices, through the entitlements client", () => {
  const epoch = new Date(NOW.getTime() - 60 * DAY).toISOString();
  const trialing = (): AccessLifecycle => ({
    state: "trialing", closedReason: null, trialEndsAt: new Date(NOW.getTime() + DAY).toISOString(),
    graceUntil: null, closedAt: null, erasureAt: null, erasedAt: null, formerlyPaid: false,
    lifecycleEpoch: epoch,
  });
  // Closed a month ago and erased in five days: owes `closed` and `erasure_week`.
  const closedThisWeek = () => closedLifecycle({ erasureAt: new Date(NOW.getTime() + 5 * DAY).toISOString() });
  const reopened = (): AccessLifecycle => ({ ...trialing(), state: "active", trialEndsAt: null });
  const cases = [
    { name: "closed", lc: closedThisWeek, kinds: ["closed", "erasure_week"] },
    { name: "trialing", lc: trialing, kinds: ["trial_two_days"] },
  ];
  const claimed = async (accountId: string) => (await db.select().from(accountLifecycleNotices)
    .where(eq(accountLifecycleNotices.accountId, accountId))).map((r) => r.kind).sort();
  const sentTo = (m: ReturnType<typeof fakeMail>, email: string) =>
    m.sent.filter((s) => s.to === email).map((s) => s.kind).sort();

  it.each(cases)("a remembered $name verdict mails nobody while the program cannot answer, nor once it answers that the account reopened", async ({ lc }) => {
    const { accountId, email } = await seedAccount();
    let t = 1_000;
    const plane = planeFor(accountId, [lc(), "down", reopened()]);
    const port = clientOn(plane.impl, () => t);
    await port.access(accountId);             // the verdict the client now holds
    t += ACCESS_TTL_MS + 1;
    const { events, log } = fakeLog();
    const m = fakeMail();
    const r = await sweepThenErase({ port, mail: m.mail, now: () => NOW, log });
    expect(sentTo(m, email), "no notice rests on a verdict the program did not give").toEqual([]);
    expect(await claimed(accountId), "and no claim row is written for it").toEqual([]);
    expect(events.filter((e) => e.accountId === accountId).map((e) => e.event),
      "one line for the skipped account").toEqual(["account_lifecycle_skipped_unanswered"]);
    expect(r.faults, "and it is counted").toBe(1);

    const m2 = fakeMail();
    await sweepThenErase({ port, mail: m2.mail, now: () => NOW });
    expect(plane.asked, "the next pass asked the program again").toHaveLength(3);
    expect(sentTo(m2, email), "and its answer owes nothing").toEqual([]);
    expect(await claimed(accountId)).toEqual([]);
  });

  it.each(cases)("the $name notices a fault skipped are sent on the next answer, once — a later fault or answer never re-sends them", async ({ lc, kinds }) => {
    const { accountId, email } = await seedAccount();
    let t = 1_000;
    const plane = planeFor(accountId, [lc(), "down", lc(), "down", lc()]);
    const port = clientOn(plane.impl, () => t);
    await port.access(accountId);
    t += ACCESS_TTL_MS + 1;
    const perPass: string[][] = [];
    for (let pass = 0; pass < 4; pass += 1) {
      const m = fakeMail();
      await sweepThenErase({ port, mail: m.mail, now: () => NOW });
      perPass.push(sentTo(m, email));
    }
    expect(perPass, "skipped on the fault, sent on the answer, never again (the notices PK)")
      .toEqual([[], [...kinds].sort(), [], []]);
    expect(await claimed(accountId)).toEqual([...kinds].sort());
    expect(plane.asked, "every pass asked the program").toHaveLength(5);
  });

  it.each(cases)("the control: a $name answer from the program sends its notices", async ({ lc, kinds }) => {
    const { accountId, email } = await seedAccount();
    const plane = planeFor(accountId, [lc()]);
    const m = fakeMail();
    const r = await sweepThenErase({
      port: clientOn(plane.impl, () => 1_000), mail: m.mail, now: () => NOW,
    });
    expect(sentTo(m, email)).toEqual([...kinds].sort());
    expect(await claimed(accountId)).toEqual([...kinds].sort());
    expect(r.faults).toBe(0);
  });
});

describe.skipIf(!PG_UP)("the erase door on real Postgres", () => {
  it.each(["hosted", "self-hosted"])("%s sweep erases nothing, then the door erases once and skips a non-due id", async (mode) => {
    // The self-hosted entry looks up accounts without row policies. The hosted route
    // receives a validated id and performs all erasure work with the API login.
    const erase = (deps: Parameters<typeof eraseOneDueAccount>[1], id: string) =>
      mode === "hosted" ? eraseRequestedAccount(bindDb(api.db, { account: null }), deps, id)
        : eraseOneDueAccount(bindDb(db, { account: null }), deps, id);
    const { accountId } = await seedAccount();
    const other = await seedAccount();
    const lc = closedLifecycle({
      closedAt: new Date(NOW.getTime() - 32 * DAY).toISOString(),
      erasureAt: new Date(NOW.getTime() - 2 * DAY).toISOString(),
    });
    const { port, released } = fakePort(new Map([[accountId, lc]]));
    await warned(accountId, lc);
    const sweep = await runPass({ port, mail: null, now: () => NOW });
    expect(sweep.erasureDue).toContain(accountId);
    expect(released, "the sweep stopped a subscription itself").toEqual([]);
    expect(await db.select().from(users).where(eq(users.accountId, accountId)), "the sweep erased inline").toHaveLength(1);

    expect(await erase({ port, now: () => NOW }, accountId)).toBe("erased");
    expect(await db.select().from(users).where(eq(users.accountId, accountId))).toHaveLength(0);
    expect(await erase({ port, now: () => NOW }, accountId)).toBe("already_erased");
    expect(released, "a repeated poke stopped the money twice").toEqual([accountId]);
    expect(await erase({ port, now: () => NOW }, other.accountId)).toBe("not_due");
    expect(await db.select().from(users).where(eq(users.accountId, other.accountId))).toHaveLength(1);
  });
});

/**
 * NO ERASURE WITHOUT A DELIVERED WARNING, AND THE WARNING OUTLIVES THE ERASURE
 * (ERASURE-WEEK-MAIL-LEAVES-NO-TRACE). The erasure deleted every notice row, so nothing could show
 * afterwards whether the week's warning went out; and nothing waited for it.
 */
describe.skipIf(!PG_UP)("the erasure waits for a delivered warning, and keeps it", () => {
  const due = () => closedLifecycle({
    closedAt: new Date(NOW.getTime() - 32 * DAY).toISOString(),
    erasureAt: new Date(NOW.getTime() - 2 * DAY).toISOString(),
  });
  const at = (ms: number) => () => new Date(NOW.getTime() + ms);
  const HOUR = 60 * 60 * 1000;
  const said = (events: ReturnType<typeof fakeLog>["events"], accountId: string) =>
    events.filter((e) => e.accountId === accountId).map((e) => `${e.level} ${e.event}`);
  const kept = async (accountId: string) =>
    (await noticesOf(accountId)).map((n) => [n.kind, n.anchor.toISOString(), n.deliveredAt]);

  it("never warned: the door holds at ERROR; the late warning names a week from now, and the erasure waits for it", async () => {
    const { accountId, email } = await seedAccount();
    const lc = due();
    const { port, released } = fakePort(new Map([[accountId, lc]]));
    const held = fakeLog();
    expect((await runPass({ port, mail: null, now: () => NOW })).erasureDue).toContain(accountId);
    expect(await eraseRequestedAccount(bindDb(api.db, { account: null }), { port, log: held.log, now: () => NOW }, accountId)).toBe("unwarned");
    expect(said(held.events, accountId)).toEqual(["error account_erasure_held_unwarned"]);
    expect(released, "the subscription is not stopped for a held erasure").toEqual([]);
    expect(await db.select().from(users).where(eq(users.accountId, accountId))).toHaveLength(1);
    expect((await db.select().from(accounts).where(eq(accounts.id, accountId)))[0]!.erasedAt).toBeNull();

    const m = fakeMail();
    await runPass({ port, mail: m.mail, now: () => NOW });
    expect(m.sent.filter((s) => s.to === email).map((s) => [s.kind, s.erasureAt])).toEqual([
      ["closed", null], ["erasure_week", new Date(NOW.getTime() + 7 * DAY).toISOString()],
    ]);
    const late = fakeLog();
    for (const later of [0, 8 * DAY - HOUR]) {
      expect(await eraseRequestedAccount(bindDb(api.db, { account: null }), { port, log: late.log, now: at(later) }, accountId), `+${later}`).toBe("unwarned");
    }
    expect(said(late.events, accountId)).toEqual(Array(2).fill("warn account_erasure_held_for_late_warning"));
    expect(await eraseRequestedAccount(bindDb(api.db, { account: null }), { port, now: at(8 * DAY + HOUR) }, accountId)).toBe("erased");
    expect(released).toEqual([accountId]);
    expect(await kept(accountId), "the delivered warning alone survives the erasure").toEqual([
      ["erasure_week", lc.erasureAt, NOW],
    ]);
  });

  it("warned in its week: the erasure runs on the plane's date, and only that warning survives it", async () => {
    const { accountId, email } = await seedAccount();
    const lc = closedLifecycle({ erasureAt: new Date(NOW.getTime() + 5 * DAY).toISOString() });
    const { port } = fakePort(new Map([[accountId, lc]]));
    const m = fakeMail();
    await runPass({ port, mail: m.mail, now: () => NOW });
    expect(m.sent.filter((s) => s.to === email).map((s) => [s.kind, s.erasureAt]))
      .toEqual([["closed", lc.erasureAt], ["erasure_week", lc.erasureAt]]);
    expect(await eraseRequestedAccount(bindDb(api.db, { account: null }), { port, now: at(6 * DAY) }, accountId)).toBe("erased");
    expect(await kept(accountId)).toEqual([["erasure_week", lc.erasureAt, NOW]]);
  });

  it("a notice every recipient skipped is not delivered, and is sent again once its claim is an hour old", async () => {
    const { accountId, email } = await seedAccount();
    const { port } = fakePort(new Map([[accountId, closedLifecycle()]]));
    const { events, log } = fakeLog();
    const r = await runPass({ port, mail: fakeMail("skipped").mail, log, now: () => NOW });
    expect([r.skipped, r.sent.closed]).toEqual([1, 0]);
    expect(said(events, accountId)).toEqual(["warn account_lifecycle_notice_skipped"]);
    expect((await noticesOf(accountId)).map((n) => n.deliveredAt)).toEqual([null]);
    const perPass: number[] = [];
    for (const later of [HOUR / 2, 2 * HOUR, 4 * HOUR]) {
      const m = fakeMail();
      await runPass({ port, mail: m.mail, now: at(later) });
      perPass.push(m.sent.filter((s) => s.to === email).length);
    }
    expect(perPass, "held at 30 minutes, sent at two hours, and never again").toEqual([0, 1, 0]);
    expect((await noticesOf(accountId)).map((n) => n.deliveredAt)).toEqual([at(2 * HOUR)()]);
  });

  /** A claim an hour stale with no delivery: a pass that died between its claim and its send. */
  const stale = async (accountId: string, lc: AccessLifecycle) => db.insert(accountLifecycleNotices).values({
    accountId, kind: "closed", anchor: new Date(lc.closedAt!), sentAt: new Date(NOW.getTime() - 2 * HOUR),
  });

  it("a stale claim without a delivery is sent again and stamped delivered", async () => {
    const { accountId, email } = await seedAccount();
    const lc = closedLifecycle();
    await stale(accountId, lc);
    const m = fakeMail();
    const r = await runPass({ port: fakePort(new Map([[accountId, lc]])).port, mail: m.mail, now: () => NOW });
    expect(m.sent.filter((s) => s.to === email).map((s) => s.kind)).toEqual(["closed"]);
    expect(r.sent.closed).toBe(1);
    expect((await noticesOf(accountId)).map((n) => [n.sentAt, n.deliveredAt])).toEqual([[NOW, NOW]]);
  });

  it("two passes racing for one stale claim send it once", async () => {
    const { accountId, email } = await seedAccount();
    const lc = closedLifecycle();
    await stale(accountId, lc);
    const { port } = fakePort(new Map([[accountId, lc]]));
    const m = fakeMail("sent", 50);
    await Promise.all([1, 2].map(() => runPass({ port, mail: m.mail, now: () => NOW })));
    expect(m.sent.filter((s) => s.to === email)).toHaveLength(1);
  });
});

/**
 * THE CONNECT REMINDER (onboarding 2026-10-25): one mail to a trial a day old that has no mailbox, keyed
 * (account, connect_reminder, the trial's start), claimed before the send and handed back if it fails.
 * It ships log-only; `send` is the switch, and it reminds only trials begun at or after its cutoff
 * (`TF_CONNECT_REMINDER_SINCE`), so the trials that began before the switch-on are never mailed.
 */
describe.skipIf(!PG_UP)("the connect reminder", () => {
  const STARTED = new Date(NOW.getTime() - 2 * DAY);
  /** Switched on before every trial these cases start, so the cutoff holds none of them back. */
  const SEND = { connectReminder: "send", connectReminderSince: new Date(STARTED.getTime() - DAY).toISOString() } as const;
  const OPEN = { mailboxes: null, storageBytes: null, canAddMailbox: true, aiEnabled: true };
  const trialLc = (): AccessLifecycle => ({
    state: "trialing", closedReason: null, trialEndsAt: new Date(NOW.getTime() + 10 * DAY).toISOString(),
    graceUntil: null, closedAt: null, erasureAt: null, erasedAt: null, formerlyPaid: false,
  });
  /** The program's trialing answer for one account, with the trial object it states; every other account open. */
  const trialPort = (
    accountId: string, trial: AccessTrial | null = { startedAt: STARTED.toISOString(), cancelScheduled: false },
  ): AccountLifecyclePassDeps["port"] => ({
    accessOrFault: async (id) => (id === accountId
      ? { ok: true, limits: OPEN, lifecycle: trialLc(), ...(trial ? { trial } : {}) }
      : { ok: true, limits: OPEN }),
    releaseAccount: async () => "none",
  });
  /** The program's trialing answer for each account by the start it states; every other account open. */
  const trialsPort = (starts: Map<string, Date>): AccountLifecyclePassDeps["port"] => ({
    accessOrFault: async (id) => {
      const start = starts.get(id);
      return start
        ? { ok: true, limits: OPEN, lifecycle: trialLc(), trial: { startedAt: start.toISOString(), cancelScheduled: false } }
        : { ok: true, limits: OPEN };
    },
    releaseAccount: async () => "none",
  });
  const remindersTo = (m: ReturnType<typeof fakeMail>, email: string) =>
    m.sent.filter((s) => s.to === email && s.kind === "connect_reminder");
  const reminderRows = async (accountId: string) => (await noticesOf(accountId))
    .filter((n) => n.kind === "connect_reminder").map((n) => [n.anchor.toISOString(), n.deliveredAt]);

  it("keeps the first reminder when the period start replaces the grant time", async () => {
    const { accountId, email } = await seedAccount();
    const mailer = fakeMail();
    for (const start of [STARTED, new Date(STARTED.getTime() + DAY / 24)]) {
      const port = trialPort(accountId, { startedAt: start.toISOString(), cancelScheduled: false });
      await runPass({
        ...SEND,
        port,
        mail: mailer.mail,
        now: () => NOW,
      });
    }
    expect(remindersTo(mailer, email)).toHaveLength(1);
    expect(await reminderRows(accountId)).toEqual([[STARTED.toISOString(), NOW]]);
  });

  it("claims only one reminder when two passes see different starts", async () => {
    const { accountId, email } = await seedAccount();
    const mailer = fakeMail();
    const passes = await Promise.all(
      [STARTED, new Date(STARTED.getTime() + DAY / 24)].map((start) => {
        const port = trialPort(accountId, { startedAt: start.toISOString(), cancelScheduled: false });
        return runPass({
          ...SEND,
          port,
          mail: mailer.mail,
          now: () => NOW,
        });
      }),
    );
    expect(passes.map((pass) => pass.faults)).toEqual([0, 0]);
    expect(remindersTo(mailer, email)).toHaveLength(1);
    expect(await reminderRows(accountId)).toHaveLength(1);
  });

  it("one mail per trial, anchored on its start and recorded delivered; a later pass sends nothing", async () => {
    const { accountId, email } = await seedAccount();
    const port = trialPort(accountId);
    const m1 = fakeMail();
    const r1 = await runPass({ ...SEND, port, mail: m1.mail, now: () => NOW });
    expect(remindersTo(m1, email).map((s) => [s.anchor, s.locale])).toEqual([[STARTED.toISOString(), "en"]]);
    expect([r1.sent.connect_reminder, r1.connectReminder])
      .toEqual([1, { mode: "send", since: SEND.connectReminderSince, owed: 1, owedSince: null }]);
    expect(await reminderRows(accountId)).toEqual([[STARTED.toISOString(), NOW]]);
    const m2 = fakeMail();
    await runPass({ ...SEND, port, mail: m2.mail, now: () => new Date(NOW.getTime() + DAY) });
    expect(remindersTo(m2, email), "at most one per trial").toEqual([]);
  });

  it("keeps finished setup out of the reminder pass even when no mailbox was connected", async () => {
    const done = await seedAccount();
    const unfinished = await seedAccount();
    await db.insert(accountSettings).values({ accountId: done.accountId, onboardingCompletedAt: NOW })
      .onConflictDoUpdate({ target: accountSettings.accountId, set: { onboardingCompletedAt: NOW } });
    const port = trialsPort(new Map([[done.accountId, STARTED], [unfinished.accountId, STARTED]]));
    const mailer = fakeMail();
    const result = await runPass({
      ...SEND, port, mail: mailer.mail, now: () => NOW,
    });
    expect(result.sent.connect_reminder).toBe(1);
    expect(remindersTo(mailer, unfinished.email)).toHaveLength(1);
    expect(remindersTo(mailer, done.email)).toHaveLength(0);
    expect(await reminderRows(done.accountId)).toHaveLength(0);
  });

  it("send reminds only trials begun at its cutoff or after: one a millisecond earlier never, on any pass", async () => {
    const since = new Date(NOW.getTime() - 2 * DAY);
    const before = await seedAccount();
    const at = await seedAccount();
    const after = await seedAccount();
    const port = trialsPort(new Map([
      [before.accountId, new Date(since.getTime() - 1)], [at.accountId, since],
      [after.accountId, new Date(since.getTime() + 60 * 60 * 1000)],
    ]));
    const passes: Array<ReturnType<typeof fakeMail>> = [];
    // Every pass while the trial still owes the reminder by the rule: more than two days of it left.
    for (const when of [NOW, new Date(NOW.getTime() + DAY), new Date(NOW.getTime() + 5 * DAY)]) {
      const m = fakeMail();
      const r = await runPass({
        port, mail: m.mail, now: () => when, connectReminder: "send", connectReminderSince: since.toISOString(),
      });
      if (when === NOW) expect(r.connectReminder).toEqual({ mode: "send", since: since.toISOString(), owed: 2, owedSince: null });
      passes.push(m);
    }
    expect(passes.map((m) => remindersTo(m, before.email).length), "begun before the cutoff").toEqual([0, 0, 0]);
    expect(passes.map((m) => remindersTo(m, at.email).length), "begun at the cutoff").toEqual([1, 0, 0]);
    expect(passes.map((m) => remindersTo(m, after.email).length), "begun after the cutoff").toEqual([1, 0, 0]);
    expect(await reminderRows(before.accountId), "nothing claimed for the held trial").toEqual([]);
    expect(await reminderRows(at.accountId)).toEqual([[since.toISOString(), NOW]]);
  });

  it("send without a cutoff that is an instant mails nothing, claims nothing, and says why once per pass", async () => {
    const { accountId, email } = await seedAccount();
    for (const [since, why] of [
      [null, "not_set"], ["", "not_set"], ["2026-09-18", "not_an_instant"], ["yesterday", "not_an_instant"],
    ] as const) {
      const { events, log } = fakeLog();
      const m = fakeMail();
      const r = await runPass({
        port: trialPort(accountId), mail: m.mail, log, now: () => NOW, connectReminder: "send", connectReminderSince: since,
      });
      expect(remindersTo(m, email), String(since)).toEqual([]);
      expect(r.connectReminder, String(since)).toEqual({ mode: "refused", since: null, owed: 0, owedSince: null });
      expect(events.filter((e) => e.event.startsWith("account_connect_reminder")).map((e) => [e.level, e.event, e.since]), String(since))
        .toEqual([["error", "account_connect_reminder_refused", why]]);
    }
    expect(await reminderRows(accountId)).toEqual([]);
  });

  it("any mailbox row counts as connected, a removed and erased one too", async () => {
    const { accountId, email } = await seedAccount();
    await db.insert(mailboxes).values({
      accountId, provider: "imap", address: `gone-${randomUUID().slice(0, 8)}@wall.test`, status: "disabled", erasedAt: NOW,
    });
    const m = fakeMail();
    await runPass({ ...SEND, port: trialPort(accountId), mail: m.mail, now: () => NOW });
    expect(remindersTo(m, email)).toEqual([]);
    expect(await reminderRows(accountId)).toEqual([]);
  });

  it("a fact the program did not state sends nothing: no trial object, no start, no cancellation word", async () => {
    for (const trial of [null, { cancelScheduled: false }, { startedAt: STARTED.toISOString() }]) {
      const { accountId, email } = await seedAccount();
      const m = fakeMail();
      await runPass({ ...SEND, port: trialPort(accountId, trial), mail: m.mail, now: () => NOW });
      expect(remindersTo(m, email), JSON.stringify(trial)).toEqual([]);
      expect(await reminderRows(accountId), JSON.stringify(trial)).toEqual([]);
    }
  });

  it("a failed send hands the claim back, and the next pass sends it once", async () => {
    const { accountId, email } = await seedAccount();
    const port = trialPort(accountId);
    const r1 = await runPass({ ...SEND, port, mail: fakeMail("failed").mail, now: () => NOW });
    expect(r1.faults).toBeGreaterThan(0);
    expect(await reminderRows(accountId), "the claim was handed back").toEqual([]);
    const m2 = fakeMail();
    await runPass({ ...SEND, port, mail: m2.mail, now: () => NOW });
    expect(remindersTo(m2, email)).toHaveLength(1);
    expect(await reminderRows(accountId)).toEqual([[STARTED.toISOString(), NOW]]);
  });

  it("log-only unless switched to send: nothing claimed or sent, one line naming the account and the trial's start", async () => {
    const { accountId, email } = await seedAccount();
    const { events, log } = fakeLog();
    const m = fakeMail();
    const r = await runPass({ port: trialPort(accountId), mail: m.mail, log, now: () => NOW });
    expect(remindersTo(m, email)).toEqual([]);
    expect(await reminderRows(accountId)).toEqual([]);
    expect(events.filter((e) => e.accountId === accountId).map((e) => [e.event, e.startedAt]))
      .toEqual([["account_connect_reminder_would_send", STARTED.toISOString()]]);
    expect([r.sent.connect_reminder, r.connectReminder]).toEqual([0, { mode: "log", since: null, owed: 1, owedSince: null }]);
  });

  it("log-only beside a cutoff counts the trials owed with it and without it, and still names each and sends nothing", async () => {
    const since = new Date(NOW.getTime() - 2 * DAY);
    const before = await seedAccount();
    const from = await seedAccount();
    const port = trialsPort(new Map([[before.accountId, new Date(since.getTime() - 1)], [from.accountId, since]]));
    const { events, log } = fakeLog();
    const m = fakeMail();
    const r = await runPass({ port, mail: m.mail, log, now: () => NOW, connectReminderSince: since.toISOString() });
    expect(m.sent).toEqual([]);
    expect(r.connectReminder).toEqual({ mode: "log", since: since.toISOString(), owed: 2, owedSince: 1 });
    expect(events.filter((e) => e.event === "account_connect_reminder_would_send").map((e) => e.accountId).sort())
      .toEqual([before.accountId, from.accountId].sort());
    expect([...await reminderRows(before.accountId), ...await reminderRows(from.accountId)]).toEqual([]);
  });
});

describe.skipIf(!PG_UP)("access, sync and notices at trial boundaries", () => {
  it.each(boundaries)("$name", async (c) => {
    const start = NOW.getTime();
    const when = new Date(start + c.day * DAY + (c.offset ?? 0));
    const date = (days?: number | null) => (days == null ? null : new Date(start + days * DAY).toISOString());
    const lifecycle = {
      state: c.state,
      closedReason: c.reason ?? null,
      trialEndsAt: date(c.end),
      graceUntil: date(c.grace),
      closedAt: date(c.closed),
      erasureAt: date(c.erase),
      erasedAt: null,
      formerlyPaid: c.paid ?? false,
      lifecycleEpoch: date(-1),
    };
    const { accountId, email } = await seedAccount();
    for (const seconds of c.attachedSeconds ?? []) {
      await db.insert(mailboxes).values({
        accountId,
        provider: "imap",
        address: seconds + email,
        createdAt: new Date(start + seconds * 1000),
      });
    }
    const m = fakeMail();
    const check = async (trial?: AccessTrial) => {
      const entitlements = {
        syncEnabled: c.sync,
        canAddMailbox: c.sync,
        aiEnabled: false,
        mailboxLimit: null,
        storageBytesLimit: null,
        reason: c.reason ?? c.state,
      };
      const client = clientOn(
        async () => ({ status: 200, json: async () => ({ entitlements, lifecycle, trial }) }),
        () => when.getTime(),
      );
      const answer = await client.access(accountId);
      expect(answer.ok).toBe(c.sync);
      expect(answer.lifecycle).toEqual(lifecycle);
      expect(erasureDue(answer.lifecycle!, when)).toBe(c.due ?? false);
      const parked = await parkedAccountsOf(client)!([accountId], when);
      expect(parked.has(accountId)).toBe(!c.sync);
      const deps: AccountLifecyclePassDeps = {
        roster: async (_limit, offset) => (offset === 0 ? [{ id: accountId, accountId }] : []),
        port: client,
        mail: m.mail,
        log: fakeLog().log,
        now: () => when,
        connectReminder: "send",
        connectReminderSince: NOW.toISOString(),
      };
      if (trial && c.connectWithStart) {
        const logged = await runPass({
          ...deps,
          connectReminder: "log",
        });
        expect(logged.connectReminder.owed).toBe(1);
        expect(m.sent).toEqual([]);
        expect(await noticesOf(accountId)).toEqual([]);
      }
      const expected = trial && c.connectWithStart ? ["connect_reminder"] : c.notices;
      for (let pass = 0; pass < 2; pass++) {
        const result = await runPass(deps);
        expect(result.withLifecycle).toBe(1);
        expect(m.sent.map((s) => s.kind)).toEqual(expected);
      }
      const claims = await noticesOf(accountId);
      expect(claims.map((n) => n.kind)).toEqual(expected);
      const anchors: Record<string, string | null> = {
        connect_reminder: date(0),
        trial_two_days: date(c.end),
        closed: date(c.closed),
        erasure_week: date(c.erase),
      };
      for (const claim of claims) {
        expect(claim.deliveredAt).not.toBeNull();
        expect(claim.anchor.toISOString()).toBe(anchors[claim.kind]);
      }
      for (const notice of m.sent) {
        if (notice.kind !== "connect_reminder") expect(notice.noMailbox).toBe(!c.attachedSeconds?.length);
      }
    };
    await check();
    if (c.state === "trialing")
      await check({ startedAt: NOW.toISOString(), cancelScheduled: c.cancelScheduled ?? false });
  });
});

describe.skipIf(!PG_UP)("unfinished signup retention", () => {
  it.each([
    "pruned",
    "margin",
    "staff",
    "locked",
    "concurrent",
    "control",
    "early",
    "exact",
    "late",
    "confirmed",
    "confirming",
    "trial",
    "paid",
    "checkout",
    "invited",
    "invite by recipient",
    "invite by consumer",
    "bootstrap",
    "held",
    "unknown",
    "mailbox",
  ])("%s signup", async (kind) => {
    const age =
      kind === "pruned"
        ? AUTH_EVENTS_RETENTION_MS + DAY
        : kind === "margin"
          ? AUTH_EVENTS_RETENTION_MS - DAY
          : kind === "control"
            ? 31 * DAY
            : 30 * DAY + (kind === "early" ? -1 : kind === "exact" ? 0 : 1);
    const createdAt = new Date(NOW.getTime() - age);
    const [account] = await db.insert(accounts).values({ createdAt }).returning();
    const accountId = account!.id;
    const email = randomUUID() + "@example.com";
    const confirm = () =>
      db.update(users).set({ emailVerifiedAt: NOW }).where(eq(users.accountId, accountId));
    const [user] = await db.insert(users).values({ accountId, email }).returning();
    if (kind === "confirmed") await confirm();
    if (kind === "invited" || kind === "invite by recipient" || kind === "invite by consumer")
      await db.insert(invites).values({
        email: kind === "invite by consumer" ? "previous-" + email : email,
        codeHash: randomUUID(),
        expiresAt: NOW,
        consumedAt: kind === "invite by recipient" ? null : createdAt,
        consumedByUserId: kind === "invite by recipient" ? null : user!.id,
        confersVerified: false,
      });
    if (kind === "staff") await db.insert(accountClosures).values({ accountId, requestId: randomUUID() });
    if (kind === "bootstrap" || kind === "pruned")
      await db
        .insert(authEvents)
        .values({ accountId, userId: user!.id, event: "enrollment_started", at: createdAt });
    if (kind === "mailbox")
      await db.insert(mailboxes).values({ accountId, address: email, provider: "imap" });
    const lifecycle = closedLifecycle({ closedReason: null, closedAt: null, erasureAt: null });
    if (kind === "trial") lifecycle.state = "trialing";
    if (kind === "paid") lifecycle.formerlyPaid = true;
    if (kind === "held") lifecycle.closedReason = "suspended";
    let scanningForWrite = false;
    const logs: unknown[] = [];
    const record = (...args: unknown[]) => logs.push(args);
    const deps: AccountLifecyclePassDeps = {
      log: { ...fakeLog().log!, info: record, error: record, warn: record },
      roster: async (_, offset) => (offset ? [] : [{ id: accountId, accountId }]),
      now: () => NOW,
      mail: null,
      connectReminderSince: NOW.toISOString(),
      port: clientOn(
        async () => {
          if (kind === "confirming" && scanningForWrite) await confirm();
          return {
            status: 200,
            json: async () => ({
              entitlements: {
                syncEnabled: false,
                canAddMailbox: false,
                aiEnabled: false,
                reason: "no_subscription",
              },
              lifecycle,
              signupUncommitted: kind === "unknown" ? undefined : kind !== "checkout",
            }),
          };
        },
        () => NOW.getTime(),
      ),
    };
    const run = (connectReminder: "log" | "send") =>
      runPass({ ...deps, connectReminder });
    const members = () => db.select({ id: users.id }).from(users).where(eq(users.accountId, accountId));
    if (kind === "pruned") {
      expect((await run("send")).faults).toBe(0);
      expect(await members()).toHaveLength(1);
      await pruneAuthEvents(bridgeTx(db), NOW);
      expect(await db.select().from(authEvents).where(eq(authEvents.accountId, accountId))).toHaveLength(0);
    }
    if (kind === "concurrent" || kind === "locked") {
      let pass!: Promise<AccountLifecyclePassResult>;
      await db.transaction(async (tx) => {
        await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountId)).for("share");
        if (kind === "concurrent")
          await tx.update(users).set({ emailVerifiedAt: NOW }).where(eq(users.accountId, accountId));
        pass = run("send");
        await Promise.race([
          pass,
          new Promise((resolve) => setTimeout(resolve, kind === "locked" ? 2500 : 400)),
        ]);
      });
      expect((await pass).faults).toBe(kind === "locked" ? 1 : 0);
      expect(await members()).toHaveLength(1);
      expect((await db.select().from(accounts).where(eq(accounts.id, accountId)))[0]!.erasedAt).toBeNull();
      return;
    }
    const due = kind === "exact" || kind === "late" || kind === "control";
    // Poked for the mails alone, the pass expires no signup, switched to send or not: that is the day's whole pass's.
    for (const mode of ["log", "send"] as const) {
      expect(await runPass({ ...deps, connectReminder: mode, noticesOnly: true }))
        .toMatchObject({ faults: 0, signupsExpired: 0, signupsWouldExpire: 0 });
    }
    expect(await members()).toHaveLength(1);
    expect(logs).toEqual([]);
    const logged = await run("log");
    expect(logged.faults).toBe(0);
    expect(await members()).toHaveLength(1);
    expect(logs).toEqual(due || kind === "confirming" ? [["signup_would_expire", {}]] : []);
    expect(logged).toMatchObject({
      signupsExpired: 0,
      signupsWouldExpire: Number(due || kind === "confirming"),
    });
    logs.length = 0;
    scanningForWrite = true;
    const passes = await Promise.all([run("send"), run("send")]);
    expect(passes.map((pass) => pass.faults)).toEqual([0, 0]);
    expect(passes.reduce((sum, pass) => sum + pass.signupsExpired, 0)).toBe(Number(due));
    expect(passes.map((pass) => pass.signupsWouldExpire)).toEqual([0, 0]);
    expect(await run("send")).toMatchObject({ faults: 0, signupsExpired: 0, signupsWouldExpire: 0 });
    const [after] = await db
      .select({ erasedAt: accounts.erasedAt })
      .from(accounts)
      .where(eq(accounts.id, accountId));
    expect(after!.erasedAt).toEqual(due ? NOW : null);
    expect(await members()).toHaveLength(due ? 0 : 1);
    expect(logs).toEqual(due ? [["signup_expired", {}]] : []);
  });
});

describe.skipIf(!PG_UP)("the pass every hour, with the clock moved across a trial's end and its wall", () => {
  const HOUR = 60 * 60 * 1000;

  it("sends the reminder once and the closure's mail once, the closure's in the first pass after the wall, and it speaks of the trial", async () => {
    const { accountId, email } = await seedAccount();
    const ended = new Date(NOW.getTime() + 30 * HOUR);
    const wall = new Date(ended.getTime() + 24 * HOUR);
    const epoch = new Date(NOW.getTime() - 60 * DAY).toISOString();
    const open = { ok: true as const, limits: { mailboxes: null, storageBytes: null, canAddMailbox: true, aiEnabled: true } };
    /** What the program answers at `t`: the trial, its day of grace, then the closure. */
    const verdictAt = (t: Date): AccessVerdict => {
      const running: AccessLifecycle = {
        state: "trialing", closedReason: null, trialEndsAt: ended.toISOString(), graceUntil: null, closedAt: null,
        erasureAt: null, erasedAt: null, formerlyPaid: false, lifecycleEpoch: epoch,
      };
      if (t.getTime() < ended.getTime()) return { ...open, lifecycle: running };
      if (t.getTime() <= wall.getTime()) return { ...open, lifecycle: { ...running, state: "grace", graceUntil: wall.toISOString() } };
      return {
        ok: false, reason: "payment_required",
        lifecycle: closedLifecycle({
          trialEndsAt: ended.toISOString(), closedAt: wall.toISOString(),
          erasureAt: new Date(wall.getTime() + 30 * DAY).toISOString(),
        }),
      };
    };
    let clock = NOW;
    const port: AccountLifecyclePassDeps["port"] = {
      accessOrFault: async (id) => (id === accountId ? verdictAt(clock) : open),
      releaseAccount: async () => "cancelled",
    };
    const m = fakeMail();
    const when: Record<string, Date[]> = {};
    // Four days of hourly passes, each seven minutes past the hour.
    for (let hour = 0; hour <= 96; hour += 1) {
      clock = new Date(NOW.getTime() + hour * HOUR + 7 * 60 * 1000);
      const before = m.sent.length;
      await runPass({ port, mail: m.mail, now: () => clock });
      for (const s of m.sent.slice(before)) if (s.to === email) (when[s.kind] ??= []).push(clock);
    }
    expect(Object.keys(when).sort()).toEqual(["closed", "trial_two_days"]);
    expect(when.trial_two_days).toHaveLength(1);
    expect(when.closed).toHaveLength(1);
    const late = when.closed![0]!.getTime() - wall.getTime();
    expect(late).toBeGreaterThan(0);
    expect(late).toBeLessThanOrEqual(HOUR);
    const closure = m.sent.find((s) => s.to === email && s.kind === "closed")!;
    expect(closure.anchor).toBe(wall.toISOString());
    // The day the wall names, as the wall and the billing page say it.
    expect(closure.trialEnded).toBe(wall.toISOString());
    expect((await noticesOf(accountId)).map((n) => n.kind).sort()).toEqual(["closed", "trial_two_days"]);
  });

  it("poked for the mails alone, at any hour, the pass names no erasure that is due and still sends what is owed", async () => {
    const { accountId, email } = await seedAccount();
    // Closed thirty-two days ago, its erasure due for two days, its week's warning never sent.
    const lc = closedLifecycle({
      closedAt: new Date(NOW.getTime() - 32 * DAY).toISOString(),
      erasureAt: new Date(NOW.getTime() - 2 * DAY).toISOString(),
    });
    const { port, released } = fakePort(new Map([[accountId, lc]]));
    const m = fakeMail();
    for (let hour = 1; hour < 24; hour += 1) {
      const at = new Date(NOW.getTime() + hour * HOUR);
      const r = await runPass({ port, mail: m.mail, now: () => at, noticesOnly: true });
      expect(r.erasureDue, `hour ${hour}`).toEqual([]);
    }
    expect(released).toEqual([]);
    expect((await db.select().from(accounts).where(eq(accounts.id, accountId)))[0]!.erasedAt).toBeNull();
    // The mails it owed went out, once each, in the first of those passes.
    expect(m.sent.filter((s) => s.to === email).map((s) => s.kind).sort()).toEqual(["closed", "erasure_week"]);
    // The whole pass of the day names the account, as it always did.
    expect((await runPass({ port, mail: m.mail, now: () => NOW })).erasureDue).toContain(accountId);
  });

  it("a paid plan's closure hands the mailer no trial end", async () => {
    const { accountId, email } = await seedAccount();
    const lc = closedLifecycle({ closedReason: "canceled", formerlyPaid: true, trialEndsAt: null });
    const { port } = fakePort(new Map([[accountId, lc]]));
    const m = fakeMail();
    await runPass({ port, mail: m.mail, now: () => NOW });
    expect(m.sent.find((s) => s.to === email && s.kind === "closed")?.trialEnded).toBeNull();
  });
});
