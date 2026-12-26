/* @postpush: alone — runAccountLifecyclePass sweeps every account of the database,
 * so its window is deployment-wide whatever the assertions below scope. */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  accounts, accountSettings, bindDb, mailboxes, users, type AccessLifecycle, type AccessVerdict,
} from "@trafficflow/db";
import { accountClosures, noteRefusedSignIn, passRosterFor } from "@trafficflow/db/cloud";
import { realPgAvailable } from "@trafficflow/db/testing";
import { runtimePg } from "../../../test/support/runtime-pg.js";
import {
  runAccountLifecyclePass, SIGN_IN_MAILS_PER_RUN, type AccountLifecyclePassDeps, type SignInRefusedMail,
} from "../src/index.js";

/**
 * THE MAIL ABOUT A REFUSED MAILBOX SIGN-IN, on real Postgres and as the API's own locked role: at most one mail to
 * an account in three days whatever a host, a provider or a mailbox does meanwhile; each mailbox named once and
 * reminded of once; and no address anywhere but in the mail to its own person.
 */
const PG_UP = await realPgAvailable();
const api = runtimePg(PG_UP);
let db: typeof api.db;
beforeAll(() => { if (PG_UP) db = api.fixtures; });

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The refusal's start; the switch went on a week before it. */
const T = Date.UTC(2026, 11, 14, 10, 58);
const at = (ms: number) => new Date(T + ms);
const ON = { signInMail: "send", signInMailSince: at(-7 * DAY).toISOString() } as const;

/** The accounts of the case that runs: every other one of the database is answered as a fault and skipped. */
let states = new Map<string, AccessLifecycle["state"]>();
beforeEach(() => { states = new Map(); });

const port: AccountLifecyclePassDeps["port"] = {
  accessOrFault: async (id): Promise<AccessVerdict | "fault"> => {
    const state = states.get(id);
    if (!state) return "fault";
    const lifecycle: AccessLifecycle = {
      state, closedReason: null, trialEndsAt: null, graceUntil: null, closedAt: null, erasureAt: null, erasedAt: null, formerlyPaid: false,
    };
    return state === "closed" || state === "erased"
      ? { ok: false, reason: "payment_required", lifecycle }
      : { ok: true, limits: { mailboxes: null, storageBytes: null, canAddMailbox: true, aiEnabled: true }, lifecycle };
  },
  releaseAccount: async () => "none",
};

/** `refused`: the provider said no. `lost`: nobody knows whether it took the mail. */
type Answer = "sent" | "refused" | "lost" | "skipped";
/** A mailer that keeps what it was asked to send, and what of it was taken. `answer` may also never come back. */
function mailer(answer: (n: number, input: SignInRefusedMail) => Answer | Promise<Answer> = () => "sent") {
  const sent: SignInRefusedMail[] = [];
  const taken: SignInRefusedMail[] = [];
  const mail = {
    sendLifecycleNotice: async () => ({ status: "sent" as const }),
    sendSignInRefused: async (_ctx: unknown, input: SignInRefusedMail) => {
      sent.push(input);
      const said = await answer(sent.length, input);
      if (said === "sent") taken.push(input);
      if (said === "refused") return { status: "failed", refused: true };
      return { status: said === "lost" ? "failed" : said };
    },
  } as unknown as AccountLifecyclePassDeps["mail"];
  return { sent, taken, mail };
}

const lines: string[] = [];
const keep = (event: string, fields?: Record<string, unknown>) => { lines.push(JSON.stringify([event, fields])); };
const log = { level: "info", child: () => log, debug: keep, info: keep, warn: keep, error: keep } as unknown as AccountLifecyclePassDeps["log"];

async function pass(mail: AccountLifecyclePassDeps["mail"], now: number, over: Partial<AccountLifecyclePassDeps> = {}) {
  const walk = bindDb(api.db, { account: null });
  return runAccountLifecyclePass(walk, {
    port, mail, now: () => at(now), log, roster: await passRosterFor(walk, "accounts"), noticesOnly: true, ...ON, ...over,
  });
}

async function account(o: { state?: AccessLifecycle["state"]; confirmed?: boolean; locale?: "de" } = {}) {
  const [a] = await db.insert(accounts).values({ name: "Brightloom" }).returning();
  const email = `ana-${randomUUID().slice(0, 8)}@brightloom.example`;
  await db.insert(users).values({ accountId: a!.id, email, emailVerifiedAt: o.confirmed === false ? null : at(-30 * DAY) });
  if (o.locale) await db.insert(accountSettings).values({ accountId: a!.id, locale: o.locale });
  states.set(a!.id, o.state ?? "active");
  return { accountId: a!.id, email };
}

/** A mailbox that works, last synced at `worked`. */
async function box(accountId: string, worked: number, over: Partial<typeof mailboxes.$inferInsert> = {}) {
  const [m] = await db.insert(mailboxes).values({
    accountId, provider: "gmail", address: `post-${randomUUID().slice(0, 8)}@brightloom.example`,
    status: "connected", lastSyncAt: at(worked), createdAt: at(-60 * DAY), ...over,
  }).returning();
  return m!;
}
type Box = Awaited<ReturnType<typeof box>>;

/** One try the provider refused at `when`, as the sync worker writes it: the row, then the attempt's own time. */
async function attempt(m: Box, when: number, wait = MINUTE, note = true): Promise<void> {
  const [now] = await db.select().from(mailboxes).where(eq(mailboxes.id, m.id));
  const began = now!.status === "error" && now!.errorCode === "auth" && now!.failedAt ? now!.failedAt : at(when);
  await db.update(mailboxes).set({
    status: "error", errorCode: "auth", failedAt: began, retryCount: now!.retryCount + 1,
    retryAfter: new Date(Math.min(at(when + wait).getTime(), began.getTime() + DAY)),
  }).where(eq(mailboxes.id, m.id));
  if (note) await noteRefusedSignIn(bindDb(db, { account: m.accountId }) as never, { accountId: m.accountId, mailboxId: m.id, at: at(when) });
}

/** The worker's own tries from `from` on: after one minute, then after twice the last wait, up to `until`. */
async function refuse(m: Box, from: number, until: number, note = true): Promise<void> {
  for (let when = from, wait = MINUTE; when <= until; when += wait, wait = Math.min(wait * 2, 3 * HOUR)) {
    await attempt(m, when, wait, note);
  }
}

/** Refused from `from` for two hours and more. */
async function refusedBox(accountId: string, from = 0, over: Partial<typeof mailboxes.$inferInsert> = {}) {
  const m = await box(accountId, from - 2 * MINUTE, over);
  await refuse(m, from, from + 2 * HOUR + 7 * MINUTE);
  return m;
}
/** The first pass after {@link refusedBox}'s last try. */
const DUE = 2 * HOUR + 10 * MINUTE;

const mend = (id: string, when: number) => db.update(mailboxes)
  .set({ status: "connected", errorCode: null, failedAt: null, retryAfter: null, retryCount: 0, lastSyncAt: at(when) })
  .where(eq(mailboxes.id, id));
/** What a rename or a new password does to the row: the outage is cleared, and no sync completed. */
const edited = (id: string) => db.update(mailboxes)
  .set({ status: "connected", errorCode: null, failedAt: null, retryAfter: null, retryCount: 0 }).where(eq(mailboxes.id, id));

const told = (m: { sent: SignInRefusedMail[] }) => m.sent.map((s) => [s.kind, s.mailboxes.map((b) => b.id)]);

/** What is kept of each refusal: when it was first and last refused, when it was named, reminded of and ended. */
async function kept(accountId: string) {
  const rows = await db.execute(sql`select mailbox_id, first_refused_at, last_refused_at, mailed_at, reminded_at, ended_at
    from mailbox_sign_in_refusals where account_id = ${accountId} order by first_refused_at, mailbox_id`);
  const ms = (v: unknown) => (v === null ? null : new Date(v as string).getTime() - T);
  return (rows as unknown as Array<Record<string, unknown>>).map((r) =>
    [r.mailbox_id, ms(r.first_refused_at), ms(r.last_refused_at), ms(r.mailed_at), ms(r.reminded_at), ms(r.ended_at)]);
}

/** Runs `act` in the marking's own transaction, once a row of the account is marked: between the mark and the send. */
async function rightAfterTheMark(accountId: string, act: string, run: () => Promise<void>): Promise<void> {
  await db.execute(sql.raw(`create or replace function zz_after_mark() returns trigger language plpgsql security definer as
    $$ begin if new.account_id = '${accountId}' then ${act}; end if; return new; end $$`));
  await db.execute(sql.raw(`create trigger zz_after_mark after update of mailed_at, reminded_at on mailbox_sign_in_refusals
    for each row when (new.mailed_at is distinct from old.mailed_at and new.mailed_at is not null
      or new.reminded_at is distinct from old.reminded_at and new.reminded_at is not null)
    execute function zz_after_mark()`));
  try { await run(); } finally {
    await db.execute(sql.raw("drop trigger zz_after_mark on mailbox_sign_in_refusals"));
    await db.execute(sql.raw("drop function zz_after_mark()"));
  }
}

describe.skipIf(!PG_UP)("the mail about a refused mailbox sign-in", () => {
  it("goes once two refused tries lie an hour apart, to the confirmed address in the account's language", async () => {
    const { accountId, email } = await account({ locale: "de" });
    await db.insert(users).values({ accountId, email: `unproven-${randomUUID().slice(0, 8)}@brightloom.example` });
    const ana = await box(accountId, -2 * MINUTE);
    const m = mailer();
    await refuse(ana, 0, 62 * MINUTE);
    expect((await pass(m.mail, 62 * MINUTE)).signInMail).toMatchObject({ owed: 0 });
    await attempt(ana, 63 * MINUTE, 64 * MINUTE);
    const r = await pass(m.mail, 64 * MINUTE);
    expect(m.sent.map((s) => [s.to, s.locale, s.kind, s.mailboxes.map((b) => [b.address, b.byPassword, b.since.getTime() - T])]))
      .toEqual([[email, "de", "sign_in_refused", [[ana.address, true, 0]]]]);
    expect(r.signInMail).toMatchObject({ mode: "send", since: ON.signInMailSince, owed: 1, mailboxes: 1, sent: 1, reminded: 0 });
    expect(await kept(accountId)).toEqual([[ana.id, 0, 63 * MINUTE, 64 * MINUTE, null, null]]);

    // Nothing for three days, one reminder, then nothing more while the refusal stands.
    for (const later of [2 * HOUR, DAY, 3 * DAY]) await pass(m.mail, later);
    expect(m.sent).toHaveLength(1);
    expect((await pass(m.mail, 64 * MINUTE + 3 * DAY)).signInMail).toMatchObject({ sent: 0, reminded: 1 });
    for (const later of [5 * DAY, 9 * DAY, 60 * DAY]) await pass(m.mail, later);
    expect(told(m)).toEqual([["sign_in_refused", [ana.id]], ["sign_in_reminder", [ana.id]]]);

    // Mended, and refused again a month later: a refusal of its own, and the old one is forgotten by then.
    await mend(ana.id, 61 * DAY);
    await pass(m.mail, 62 * DAY);
    expect((await kept(accountId)).map((k) => k[5])).toEqual([61 * DAY]);
    await refuse(ana, 90 * DAY, 90 * DAY + 63 * MINUTE);
    await pass(m.mail, 90 * DAY + 64 * MINUTE);
    expect(told(m).slice(2)).toEqual([["sign_in_refused", [ana.id]]]);
    expect(await kept(accountId)).toEqual([[ana.id, 90 * DAY, 90 * DAY + 63 * MINUTE, 90 * DAY + 64 * MINUTE, null, null]]);
  });

  it("names what is due now, and a mailbox refused later in the next mail, three days on", async () => {
    const { accountId } = await account();
    const ana = await refusedBox(accountId);
    const ben = await box(accountId, 40 * MINUTE, { authKind: "oauth" });
    await refuse(ben, 100 * MINUTE, 131 * MINUTE);
    const m = mailer();
    await pass(m.mail, DUE);
    await refuse(ben, 163 * MINUTE, 163 * MINUTE);
    for (const later of [4 * HOUR, DAY, 2 * DAY]) await pass(m.mail, later);
    expect(told(m)).toEqual([["sign_in_refused", [ana.id]]]);
    await pass(m.mail, DUE + 3 * DAY);
    await pass(m.mail, DUE + 6 * DAY);
    for (const later of [9, 12, 40]) await pass(m.mail, DUE + later * DAY);
    // The first says so where one mailbox is named for the first time; the last reminds of that one alone.
    expect(told(m).slice(1)).toEqual([["sign_in_refused", [ana.id, ben.id]], ["sign_in_reminder", [ben.id]]]);
    expect((await kept(accountId)).map((k) => k.slice(3, 5)))
      .toEqual([[DUE, DUE + 3 * DAY], [DUE + 3 * DAY, DUE + 6 * DAY]]);
  });

  it("a mail whose answer was lost counts as sent: no second one, also when a mailbox of it was mended meanwhile", async () => {
    const { accountId } = await account();
    const ana = await refusedBox(accountId);
    const ben = await refusedBox(accountId, 30 * MINUTE);
    // The provider took it, and the process ended before it heard so.
    const dies = mailer(() => { throw new Error("the process ended"); });
    await pass(dies.mail, 3 * HOUR);
    expect(told(dies)).toEqual([["sign_in_refused", [ana.id, ben.id]]]);
    await mend(ana.id, 3 * HOUR + 5 * MINUTE);
    const m = mailer();
    for (const later of [30 * MINUTE, 61 * MINUTE, 2 * HOUR, DAY, 3 * DAY - MINUTE]) await pass(m.mail, 3 * HOUR + later);
    expect(m.sent).toEqual([]);
    await pass(m.mail, 3 * HOUR + 3 * DAY);
    expect(told(m)).toEqual([["sign_in_reminder", [ben.id]]]);
  });

  it("an address its provider always refuses costs the other one no second mail", async () => {
    const { accountId, email } = await account();
    const other = `bounces-${randomUUID().slice(0, 8)}@brightloom.example`;
    await db.insert(users).values({ accountId, email: other, emailVerifiedAt: at(-30 * DAY) });
    await refusedBox(accountId);
    const m = mailer((_, input) => (input.to === other ? "refused" : "sent"));
    for (let hour = 0; hour < 4; hour++) await pass(m.mail, DUE + hour * HOUR);
    expect(m.taken.map((s) => s.to)).toEqual([email]);
    expect(m.sent).toHaveLength(2);
  });

  it("only a mail its provider refused for every recipient is taken back; a lost answer and a skipped one are not", async () => {
    const cases: Array<[Answer[], number]> = [
      [["refused", "refused"], 2], [["refused", "skipped"], 2], [["lost", "refused"], 1], [["skipped", "skipped"], 1], [["sent", "skipped"], 1],
    ];
    for (const [answers, mails] of cases) {
      const { accountId } = await account();
      await db.insert(users).values({ accountId, email: `ben-${randomUUID().slice(0, 8)}@brightloom.example`, emailVerifiedAt: at(-30 * DAY) });
      const ana = await refusedBox(accountId);
      const m = mailer((n) => answers[(n - 1) % 2]!);
      await pass(m.mail, DUE);
      expect((await kept(accountId))[0]![3], answers.join()).toBe(mails === 2 ? null : DUE);
      await pass(m.mail, DUE + HOUR);
      expect(m.sent.length / 2, answers.join()).toBe(mails);
      expect(new Set(m.sent.map((s) => s.kind))).toEqual(new Set(["sign_in_refused"]));
      await mend(ana.id, DUE + 2 * HOUR);
      states.delete(accountId);
    }
  });

  it("a refusal that began before the start date stays an old one through a rename that starts it anew", async () => {
    const start = { signInMailSince: at(0).toISOString() };
    const { accountId } = await account();
    const ana = await box(accountId, -10 * MINUTE);
    await refuse(ana, -5 * MINUTE, -2 * MINUTE);
    await edited(ana.id);
    await refuse(ana, 5 * MINUTE, DAY);
    const m = mailer();
    for (const later of [2 * HOUR, DAY, 5 * DAY]) {
      expect((await pass(m.mail, later, start)).signInMail, String(later)).toMatchObject({ owed: 0, older: 1 });
    }
    expect(m.sent).toEqual([]);
  });

  it("a mailbox that was idle for hours before the start date and is refused right after it is a new case", async () => {
    const { accountId } = await account();
    const ana = await box(accountId, -2 * HOUR);
    await refuse(ana, 5 * MINUTE, 3 * HOUR);
    const m = mailer();
    await pass(m.mail, 3 * HOUR, { signInMailSince: at(0).toISOString() });
    expect(m.sent.map((s) => s.mailboxes.map((b) => b.since.getTime() - T))).toEqual([[5 * MINUTE]]);
  });

  it("a mailbox first refused a minute after another's reminder is told on its own, not taken for told", async () => {
    const { accountId } = await account();
    const ana = await refusedBox(accountId);
    const ben = await box(accountId, DUE + 3 * DAY - 2 * HOUR);
    const m = mailer();
    await pass(m.mail, DUE);
    await pass(m.mail, DUE + 3 * DAY);
    await refuse(ben, DUE + 3 * DAY + MINUTE, DUE + 4 * DAY);
    for (const days of [4, 5, 6, 9, 12]) await pass(m.mail, DUE + days * DAY);
    expect(told(m)).toEqual([
      ["sign_in_refused", [ana.id]], ["sign_in_reminder", [ana.id]], ["sign_in_refused", [ben.id]], ["sign_in_reminder", [ben.id]],
    ]);
  });

  it("a mailbox mended between the mark and the send is not named, and costs the other neither its first mail nor its reminder", async () => {
    const { accountId } = await account();
    const ana = await refusedBox(accountId);
    const m = mailer();
    await pass(m.mail, DUE);
    const ben = await refusedBox(accountId, 2 * DAY);
    await rightAfterTheMark(accountId,
      `update mailboxes set status = 'connected', error_code = null, failed_at = null where id = '${ana.id}'`,
      async () => { await pass(m.mail, DUE + 3 * DAY); });
    await pass(m.mail, DUE + 6 * DAY);
    expect(told(m)).toEqual([["sign_in_refused", [ana.id]], ["sign_in_refused", [ben.id]], ["sign_in_reminder", [ben.id]]]);
  });

  it("a refusal that began anew between the mark and the send is another one: not mailed yet, and later with its own first mail", async () => {
    const { accountId } = await account();
    const ana = await refusedBox(accountId);
    const [worked, again] = [DUE + MINUTE, DUE + 2 * MINUTE];
    const m = mailer();
    // A sync completed, and the provider refused the next try: the mailbox is refused as before, by one try.
    await rightAfterTheMark(accountId, `update mailboxes set last_sync_at = '${at(worked).toISOString()}', failed_at = '${at(again).toISOString()}'
        where id = '${ana.id}';
      update mailbox_sign_in_refusals set ended_at = '${at(worked).toISOString()}' where mailbox_id = '${ana.id}';
      insert into mailbox_sign_in_refusals (account_id, mailbox_id, first_refused_at, last_refused_at)
        values ('${accountId}', '${ana.id}', '${at(again).toISOString()}', '${at(again).toISOString()}')`, async () => {
      expect((await pass(m.mail, DUE)).signInMail).toMatchObject({ sent: 0, owed: 0, mended: 1 });
    });
    expect(m.sent).toEqual([]);
    expect((await kept(accountId)).map((k) => [k[1], k[3], k[5]])).toEqual([[0, null, worked], [again, null, null]]);
    await attempt(ana, again + 61 * MINUTE);
    await pass(m.mail, again + 62 * MINUTE);
    expect(m.sent.map((s) => [s.kind, s.mailboxes.map((b) => [b.id, b.since.getTime() - T])])).toEqual([["sign_in_refused", [[ana.id, again]]]]);
  });

  it("nothing is sent when all of it is mended, erased or closed between the mark and the send", async () => {
    const acts: Array<[string, string]> = [
      ["mended", "update mailboxes set status = 'connected', error_code = null, failed_at = null where account_id = new.account_id"],
      ["erased", "update accounts set erased_at = now() where id = new.account_id"],
      ["closed by staff", "insert into account_closures (account_id, request_id) values (new.account_id, 'r')"],
    ];
    for (const [what, act] of acts) {
      const { accountId } = await account();
      await refusedBox(accountId);
      const m = mailer();
      await rightAfterTheMark(accountId, act, async () => {
        expect((await pass(m.mail, DUE)).signInMail, what).toMatchObject({ mended: 1, owed: 0 });
      });
      expect(m.sent, what).toEqual([]);
      expect((await kept(accountId)).map((k) => k[3]), what).toEqual([null]);
      states.delete(accountId);
    }
  });

  it("nobody further is told once it is mended, erased or closed while the first one is being sent", async () => {
    const acts: Array<[string, string]> = [
      ["mended", "update mailboxes set status = 'connected', error_code = null, failed_at = null where account_id = "],
      ["erased", "update accounts set erased_at = now() where id = "],
      ["closed by staff", "insert into account_closures (request_id, account_id) select 'r', id from accounts where id = "],
    ];
    for (const [what, act] of acts) {
      const { accountId } = await account();
      await db.insert(users).values({ accountId, email: `ben-${randomUUID().slice(0, 8)}@brightloom.example`, emailVerifiedAt: at(-DAY) });
      await refusedBox(accountId);
      const m = mailer(async () => { await db.execute(sql.raw(`${act}'${accountId}'`)); return "sent"; });
      expect((await pass(m.mail, DUE)).signInMail, what).toMatchObject({ sent: 1, owed: 1 });
      expect(m.sent, what).toHaveLength(1);
      states.delete(accountId);
    }
  });

  it("one refusal is no hour of them, however long it stands and whoever asks for another try", async () => {
    const { accountId } = await account();
    const ana = await box(accountId, -2 * MINUTE);
    await attempt(ana, 0, MINUTE);
    const m = mailer();
    await pass(m.mail, 30 * MINUTE);
    // The worker stopped; the person's own refresh clears the wait.
    await db.update(mailboxes).set({ retryAfter: null }).where(eq(mailboxes.id, ana.id));
    for (const later of [2 * HOUR, DAY, 2 * DAY, 9 * DAY]) await pass(m.mail, later);
    expect(m.sent).toEqual([]);
  });

  it("two mailboxes refused before the switch is on get exactly one mail, with a start date earlier that day", async () => {
    const start = { signInMailSince: at(-3 * HOUR).toISOString() };
    for (const [what, noted] of [["the tries noted as they were made", true], ["a worker that noted none of them", false]] as const) {
      const { accountId } = await account();
      const ana = await box(accountId, -2 * MINUTE);
      const ben = await box(accountId, -MINUTE);
      await refuse(ana, 0, 63 * MINUTE, noted);
      await refuse(ben, 0, 63 * MINUTE, noted);
      const m = mailer();
      await pass(m.mail, 64 * MINUTE, { signInMail: undefined });
      await refuse(ana, 127 * MINUTE, 127 * MINUTE, noted);
      await refuse(ben, 127 * MINUTE, 127 * MINUTE, noted);
      await db.update(mailboxes).set({ retryAfter: at(255 * MINUTE) }).where(eq(mailboxes.accountId, accountId));
      const counted = (await pass(m.mail, 3 * HOUR, { ...start, signInMail: "log" })).signInMail;
      expect(counted, what).toMatchObject({ owed: 1, mailboxes: 2, older: 0 });
      expect(m.sent).toEqual([]);
      for (const later of [3 * HOUR, 4 * HOUR, 5 * HOUR, DAY]) await pass(m.mail, later, start);
      expect(told(m), what).toEqual([["sign_in_refused", [ana.id, ben.id].sort()]]);
      states.delete(accountId);
    }
  });

  it("a mailbox the worker gave up on days ago is mailed once by the first run, with its true start", async () => {
    const { accountId } = await account();
    // Refused for a day before anybody noted tries; the last wait ends where the tries do.
    await box(accountId, -2 * MINUTE, { status: "error", errorCode: "auth", failedAt: at(0), retryAfter: at(DAY), retryCount: 14 });
    await box(accountId, -30 * DAY - MINUTE, { status: "error", errorCode: "auth", failedAt: at(-30 * DAY), retryAfter: at(-29 * DAY), retryCount: 14 });
    const m = mailer();
    const run = 5 * DAY;
    const counted = (await pass(m.mail, run, { signInMail: "log" })).signInMail;
    expect(counted).toMatchObject({ mode: "log", owed: 1, mailboxes: 1, older: 1, sent: 0 });
    const did = (await pass(m.mail, run)).signInMail;
    expect({ ...did, mode: "log", sent: 0 }, "the count said what the switch-on does").toEqual(counted);
    expect(m.sent.map((s) => [s.kind, s.mailboxes.map((b) => b.since.getTime() - T)])).toEqual([["sign_in_refused", [0]]]);
    for (const later of [HOUR, DAY, 3 * DAY - MINUTE]) await pass(m.mail, run + later);
    expect(m.sent).toHaveLength(1);
    await pass(m.mail, run + 3 * DAY);
    expect(m.sent.map((s) => s.kind)).toEqual(["sign_in_refused", "sign_in_reminder"]);
  });

  it("at most one mail in three days, whatever happens to the mailboxes it named", async () => {
    const { accountId } = await account();
    const ana = await refusedBox(accountId);
    const m = mailer();
    await pass(m.mail, DUE);
    const ben = await refusedBox(accountId, 5 * HOUR);
    // The named mailbox is removed for good, and another one was refused meanwhile.
    await db.update(mailboxes).set({ status: "disabled", erasedAt: at(3 * HOUR) }).where(eq(mailboxes.id, ana.id));
    const mails: number[] = [];
    for (let h = 3; h <= 24 * 7; h++) {
      const before = m.sent.length;
      await pass(m.mail, DUE + h * HOUR);
      if (m.sent.length > before) mails.push(h);
    }
    expect(mails).toEqual([72, 144]);
    expect(told(m).slice(1)).toEqual([["sign_in_refused", [ben.id]], ["sign_in_reminder", [ben.id]]]);
  });

  it("a mailbox that works by night and is refused by day is one mail in three days", async () => {
    const { accountId } = await account();
    const ana = await box(accountId, -2 * MINUTE);
    const m = mailer();
    const mails: number[] = [];
    for (let day = 0; day < 9; day++) {
      await refuse(ana, day * DAY, day * DAY + 3 * HOUR);
      const before = m.sent.length;
      await pass(m.mail, day * DAY + 4 * HOUR);
      if (m.sent.length > before) mails.push(day);
      await mend(ana.id, day * DAY + 10 * HOUR);
      await pass(m.mail, day * DAY + 11 * HOUR);
    }
    expect(mails).toEqual([0, 3, 6]);
    expect(new Set(m.sent.map((s) => s.kind))).toEqual(new Set(["sign_in_refused"]));
  });

  it("two hosts at once send one copy, and so do two that disagree by a minute", async () => {
    for (const apart of [0, MINUTE]) {
      const { accountId } = await account();
      await refusedBox(accountId);
      const m = mailer(async () => { await new Promise((r) => setTimeout(r, 50)); return "sent"; });
      const [a, b] = await Promise.all([pass(m.mail, DUE), pass(m.mail, DUE + apart)]);
      expect(m.sent, `apart ${apart}`).toHaveLength(1);
      expect([a.faults - faultsOfOthers(a), b.faults - faultsOfOthers(b)]).toEqual([0, 0]);
      states.delete(accountId);
    }
  });

  it("nobody is mailed about a closed or erased account, an unconfirmed address, a switched-off mailbox or another fault", async () => {
    const closed = await account({ state: "closed" });
    await refusedBox(closed.accountId);
    const byStaff = await account();
    await refusedBox(byStaff.accountId);
    await db.insert(accountClosures).values({ accountId: byStaff.accountId, requestId: "r" });
    const erased = await account();
    await refusedBox(erased.accountId);
    await db.update(accounts).set({ erasedAt: at(0) }).where(eq(accounts.id, erased.accountId));
    const unconfirmed = await account({ confirmed: false });
    await refusedBox(unconfirmed.accountId);
    const other = await account();
    const off = await refusedBox(other.accountId);
    await db.update(mailboxes).set({ status: "disabled" }).where(eq(mailboxes.id, off.id));
    for (const errorCode of ["connect", "tls", "timeout", "storage", "sync", "unknown"]) {
      await box(other.accountId, -MINUTE, { status: "error", errorCode, failedAt: at(0), retryAfter: at(DAY) });
    }
    const m = mailer();
    const r = await pass(m.mail, 5 * HOUR);
    expect(m.sent).toEqual([]);
    expect(r.signInMail).toMatchObject({ owed: 0, unconfirmed: 1 });
  });

  it("a trial, a grace and a dunning account are mailed like a paid one", async () => {
    for (const state of ["trialing", "grace", "past_due"] as const) {
      const { accountId } = await account({ state });
      await refusedBox(accountId);
      const m = mailer();
      await pass(m.mail, DUE);
      expect(m.sent, state).toHaveLength(1);
    }
  });

  it("a start date in the future holds everything back until it", async () => {
    const { accountId } = await account();
    const ana = await refusedBox(accountId);
    const later = { signInMailSince: at(2 * DAY).toISOString() };
    const m = mailer();
    for (const now of [DUE, 3 * DAY]) expect((await pass(m.mail, now, later)).signInMail).toMatchObject({ mode: "send", owed: 0, older: 1 });
    await mend(ana.id, 4 * DAY);
    await refuse(ana, 4 * DAY + HOUR, 4 * DAY + 4 * HOUR);
    await pass(m.mail, 4 * DAY + 4 * HOUR, later);
    expect(m.sent).toHaveLength(1);
  });

  it("off says nothing; the count marks nothing; without a readable start date neither counts nor sends", async () => {
    const { accountId } = await account();
    await refusedBox(accountId);
    await refusedBox(accountId, MINUTE);
    const m = mailer();
    const none = { owed: 0, mailboxes: 0, older: 0, mended: 0, unconfirmed: 0, sent: 0, reminded: 0 };
    expect((await pass(m.mail, 3 * HOUR, { signInMail: undefined })).signInMail).toEqual({ mode: "off", since: null, ...none });
    lines.length = 0;
    expect((await pass(m.mail, 3 * HOUR, { signInMail: "log" })).signInMail)
      .toEqual({ ...none, mode: "log", since: ON.signInMailSince, owed: 1, mailboxes: 2 });
    expect(lines.filter((l) => l.includes("sign_in_mail_would_send"))).toHaveLength(1);
    for (const signInMail of ["log", "send"] as const) {
      for (const signInMailSince of [null, "", "2026-12-14", "soon"]) {
        lines.length = 0;
        expect((await pass(m.mail, 3 * HOUR, { signInMail, signInMailSince })).signInMail).toEqual({ mode: "refused", since: null, ...none });
        expect(lines.filter((l) => l.includes("sign_in_mail_refused")), String(signInMailSince)).toHaveLength(1);
      }
    }
    expect(m.sent).toEqual([]);
    expect((await kept(accountId)).map((k) => k[3])).toEqual([null, null]);
  });

  it("no mailer leaves it owed and unmarked", async () => {
    const { accountId } = await account();
    await refusedBox(accountId);
    expect((await pass(null, DUE)).unmailable).toBe(1);
    expect((await kept(accountId)).map((k) => k[3])).toEqual([null]);
  });

  it("one sweep mails a bounded number of accounts and the next one goes on", async () => {
    const all = await Promise.all(Array.from({ length: SIGN_IN_MAILS_PER_RUN + 5 }, () => account()));
    for (const a of all) await refusedBox(a.accountId);
    const m = mailer();
    await pass(m.mail, DUE);
    expect(m.sent).toHaveLength(SIGN_IN_MAILS_PER_RUN);
    await pass(m.mail, DUE + MINUTE);
    expect(m.sent).toHaveLength(all.length);
    expect(new Set(m.sent.map((s) => s.to)).size).toBe(all.length);
  });

  it("no line this pass logs holds an address", () => {
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.filter((l) => l.includes("@"))).toEqual([]);
  });
});

/** The accounts of other cases, which the port answers as a fault: the pass counts one each. */
const faultsOfOthers = (r: { accounts: number; withLifecycle: number }) => r.accounts - r.withLifecycle;
