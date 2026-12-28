import { randomUUID } from "node:crypto";
import {
  changeLog,
  folderState,
  mailboxes,
  messageBodies,
  messages,
  messageStates,
  rules,
} from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import { makeTestDb } from "@trafficflow/db/testing";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { makeSignatureCheck } from "@trafficflow/core/adapters/dkim";
import {
  DrizzleRepo,
  junkLiftSince,
  makeDrizzleRepo,
  type WorkerRepo,
} from "@trafficflow/core/adapters/drizzle-repo";
import type { MailboxAdapter } from "@trafficflow/core/adapters/imap";
import { fakeKeys, letter, nodemailerSign, rsaKey } from "../../core/test/fixtures/dkim-signed.js";
import { JUNK_LIFT_EVERY_MS, JUNK_SIGNATURES_PER_RUN, junkAllowedPass } from "../src/junk-allowed.js";

/**
 * THE LETTERS THAT ALREADY LIE IN THE SERVER'S SPAM FOLDER AGAINST THE PERSON'S OWN RULE, on both
 * stores: the hosted worker, the desktop and the phone run the one statement. Registered in
 * `test/vitest.sqlite.config.ts`.
 */
const NOW = new Date("2026-12-28T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
const SPAM = "ohmail/Quarantine";
const SENDER = "support@lichtgrat.example";

async function world() {
  const db = await makeTestDb();
  const accountId = randomUUID();
  const [box] = await db
    .insert(mailboxes)
    .values({
      accountId,
      provider: "imap",
      address: "me@own.example",
      status: "connected",
      createdAt: ago(30),
    })
    .returning();
  await db.insert(rules).values({
    accountId,
    kind: "sender",
    match: SENDER,
    destination: "ohmail/News",
    priority: 0,
    provenance: "manual",
    enabled: true,
    createdAt: ago(14),
  });
  let n = 0;
  const seed = async (
    over: Partial<typeof messages.$inferInsert> = {},
    state: Partial<typeof folderState.$inferInsert> = {},
  ) => {
    const i = n++;
    const [m] = await db
      .insert(messages)
      .values({
        accountId,
        mailboxId: box!.id,
        dedupKey: `junk:${randomUUID()}`,
        bodyHash: `h${i}`,
        subject: "What is new",
        fromAddress: SENDER,
        authVerdict: "pass",
        arrivedAt: ago(1),
        nativeLocator: { folder: "Junk", ref: `1:${i}` },
        ...over,
      })
      .returning();
    await db.insert(messageBodies).values({ messageId: m!.id, accountId, text: "The winter issue is here." });
    await db.insert(folderState).values({
      messageId: m!.id,
      accountId,
      desiredFolder: SPAM,
      observedFolder: "Junk",
      lastSetBy: "external",
      reconcileStatus: "reconciled",
      conflict: false,
      ...state,
    });
    return m!.id;
  };
  const stateOf = async (id: string) =>
    (await db.select().from(folderState).where(eq(folderState.messageId, id)))[0]!;
  const since = async () => junkLiftSince(new DrizzleRepo(db as never), box!.id, NOW);
  const lift = async () => {
    const from = await since();
    return from === undefined
      ? 0
      : db.transaction(async (tx) =>
          new DrizzleRepo(tx as never, dialect(db)).liftAllowedFromJunk({
            accountId,
            mailboxId: box!.id,
            junkFolder: "Junk",
            since: from,
            now: NOW,
          }),
        );
  };
  const moved = (id: string) =>
    db.insert(changeLog).values({
      accountId,
      seq: BigInt(1000 + n),
      entityType: "message",
      entityId: id,
      op: "move",
      meta: { from: "ohmail/News", to: SPAM },
    });
  return { db, accountId, box: box!, seed, stateOf, since, lift, moved };
}

describe("letters already in the server's spam folder", () => {
  it("one the person's rule lets in goes where the rule says, once, as a move that is owed", async () => {
    const w = await world();
    const id = await w.seed();
    expect(await w.lift()).toBe(1);
    expect(await w.stateOf(id)).toMatchObject({
      desiredFolder: "ohmail/News",
      observedFolder: "Junk",
      lastSetBy: "us",
      reconcileStatus: "pending",
    });
    const log = await w.db
      .select()
      .from(changeLog)
      .where(and(eq(changeLog.accountId, w.accountId), eq(changeLog.entityId, id)));
    expect(log.map((c) => [c.op, c.meta])).toEqual([["move", { from: SPAM, to: "ohmail/News" }]]);
    expect(await w.lift()).toBe(0);
  });

  it("every letter the rule does not speak for stays", async () => {
    const w = await world();
    const kept = {
      "of a stranger": await w.seed({ fromAddress: "win@prize.example" }),
      "of a forged sender": await w.seed({ authVerdict: "fail" }),
      "of an unconfirmed sender": await w.seed({ authVerdict: "unavailable" }),
      "never checked": await w.seed({ authVerdict: null }),
      "past the bound": await w.seed({ arrivedAt: ago(8) }),
      "of an unknown age": await w.seed({ arrivedAt: null }),
      deleted: await w.seed({ deletedAt: ago(1) }),
      "put into spam by the person here": await w.seed({}, { lastSetBy: "us" }),
      "read in another program before ohmail met it": await w.seed({ unread: false }),
    };
    const byHand = await w.seed();
    await w.moved(byHand);
    const later = await w.seed();
    await w.db
      .insert(messageStates)
      .values({ messageId: later, accountId: w.accountId, state: "reply_later" } as never);
    expect(await w.lift()).toBe(0);
    for (const [what, id] of Object.entries({
      ...kept,
      "moved into spam by hand": byHand,
      "put aside": later,
    })) {
      expect((await w.stateOf(id)).desiredFolder, what).toBe(SPAM);
    }
  });

  it("one read in ohmail is brought home", async () => {
    const w = await world();
    const id = await w.seed({ unread: false, lastReadAt: ago(0.5) });
    expect(await w.lift()).toBe(1);
    expect((await w.stateOf(id)).desiredFolder).toBe("ohmail/News");
  });

  it("nothing is lifted by a rule younger than the letter, a rule ohmail wrote, or a later no", async () => {
    const w = await world();
    await w.db.update(rules).set({ createdAt: ago(0) });
    const id = await w.seed();
    expect(await w.lift(), "younger").toBe(0);
    await w.db.update(rules).set({ createdAt: ago(14), provenance: "promoted" });
    expect(await w.lift(), "ohmail's own").toBe(0);
    await w.db.update(rules).set({ provenance: "manual", destination: SPAM });
    expect(await w.lift(), "turned into a no").toBe(0);
    await w.db.update(rules).set({ destination: "ohmail/News" });
    await w.db.insert(rules).values({
      accountId: w.accountId,
      kind: "sender",
      match: SENDER,
      destination: "ohmail/Screened",
      priority: 0,
      provenance: "manual",
      enabled: true,
    });
    expect(await w.lift(), "a no beside it").toBe(0);
    expect((await w.stateOf(id)).desiredFolder).toBe(SPAM);
  });

  it("the bound is a week, never before the mailbox was connected, and none while folders are off", async () => {
    const w = await world();
    expect(await w.since()).toEqual(ago(7));
    await w.db
      .update(mailboxes)
      .set({ createdAt: ago(2) })
      .where(eq(mailboxes.id, w.box.id));
    expect(await w.since()).toEqual(ago(2));
    const old = await w.seed({ arrivedAt: ago(3) });
    expect(await w.lift(), "older than the connection: a first import").toBe(0);
    await w.db
      .update(mailboxes)
      .set({ foldersDisabledAt: ago(1) })
      .where(eq(mailboxes.id, w.box.id));
    expect(await w.since()).toBeUndefined();
    expect((await w.stateOf(old)).desiredFolder).toBe(SPAM);
  });
});

describe("where Not junk brings a letter", () => {
  const at = (w: Awaited<ReturnType<typeof world>>, uid: number) =>
    new DrizzleRepo(w.db as never).notJunkPlace({
      accountId: w.accountId,
      mailboxId: w.box.id,
      folder: "Junk",
      uidValidity: "1",
      uid,
    });

  it("is the place of the person's own rule, whatever is known of the sender, the letter's age or its earlier moves", async () => {
    const w = await world();
    await w.seed({ authVerdict: "fail", arrivedAt: ago(90) });
    await w.seed({ authVerdict: null }, { lastSetBy: "us" });
    const moved = await w.seed({ authVerdict: "unavailable" });
    await w.moved(moved);
    expect([await at(w, 0), await at(w, 1), await at(w, 2)]).toEqual([
      "ohmail/News",
      "ohmail/News",
      "ohmail/News",
    ]);
  });

  it("is nowhere of its own where no rule of theirs places the sender, or it keeps the mail back", async () => {
    const w = await world();
    await w.seed({ fromAddress: "win@prize.example" });
    await w.seed();
    expect(await at(w, 0), "no rule").toBeNull();
    expect(await at(w, 7), "a letter ohmail does not hold").toBeNull();
    for (const over of [
      { provenance: "promoted" },
      { provenance: "manual", subjectContains: "invoice" },
      { subjectContains: null, destination: "ohmail/Screened" },
      { destination: SPAM },
      { destination: "ohmail/News", enabled: false },
    ]) {
      await w.db.update(rules).set(over);
      expect(await at(w, 1), JSON.stringify(over)).toBeNull();
    }
  });
});

describe("letters in the server's spam folder whose sender it said nothing about", () => {
  const KEY = rsaKey();
  const OTHER = rsaKey();
  const raw = (from = `Lichtgrat <${SENDER}>`) => letter({ from });
  const signed = () => nodemailerSign(raw(), "lichtgrat.example", "s1", KEY);

  /** The mailbox's Junk as the server answers it, and one run of the pass over it. */
  async function run(
    w: Awaited<ReturnType<typeof world>>,
    junk: ReadonlyMap<number, string>,
    o: { epoch?: string; budgetMs?: number; at?: Date; dead?: boolean } = {},
  ) {
    const keys = fakeKeys(
      o.dead
        ? {}
        : {
            "s1._domainkey.lichtgrat.example": KEY.record,
            "s1._domainkey.sender-service.example": OTHER.record,
          },
    );
    const lookup = o.dead ? { lookup: async () => ({ kind: "error" as const }) } : keys;
    const at = o.at ?? NOW;
    const fetched: number[] = [];
    let inWrite = false;
    const repo = makeDrizzleRepo(w.db as never) as WorkerRepo;
    const adapter = {
      fetchByUid: async (folder: string, uids: readonly number[]) => {
        expect(inWrite, "no network inside a transaction").toBe(false);
        fetched.push(...uids);
        return {
          uidValidity: o.epoch ?? "1",
          oversize: [],
          absent: uids.filter((u) => !junk.has(u)),
          creates: uids
            .filter((u) => junk.has(u))
            .map((u) => ({
              type: "create" as const,
              locator: { folder, ref: `1:${u}` },
              raw: Buffer.from(junk.get(u)!, "latin1"),
            })),
        };
      },
    } as unknown as MailboxAdapter;
    const moved = await junkAllowedPass({
      repo,
      adapter,
      accountId: w.accountId,
      mailboxId: w.box.id,
      junkFolder: "Junk",
      trustedAuthservIds: new Set(["mx.provider.example"]),
      signatures: {
        ...makeSignatureCheck({ keys: lookup, now: () => at }),
        listLetters: false,
        needsAction: false,
        budget: { remainingMs: o.budgetMs ?? 4_000 },
      },
      write: async (fn) => {
        inWrite = true;
        try {
          return await w.db.transaction((tx) =>
            fn(new DrizzleRepo(tx as never, dialect(w.db)) as unknown as WorkerRepo),
          );
        } finally {
          inWrite = false;
        }
      },
      now: () => at,
    });
    return { moved, fetched, asked: keys.calls };
  }
  const unspoken = { authVerdict: "unavailable" };

  it("one its own signature confirms comes home by the same move, and is read again once", async () => {
    const w = await world();
    const id = await w.seed(unspoken);
    expect(await run(w, new Map([[0, await signed()]]))).toMatchObject({ moved: 1, fetched: [0] });
    expect(await w.stateOf(id)).toMatchObject({
      desiredFolder: "ohmail/News",
      lastSetBy: "us",
      reconcileStatus: "pending",
    });
    const [row] = await w.db.select().from(messages).where(eq(messages.id, id));
    expect(row!.authVerdict).toBe("pass");
  });

  it("unsigned, unaligned, changed, forged and failed ones stay, and are not read again", async () => {
    const w = await world();
    const cases = [
      raw(),
      await nodemailerSign(raw(), "sender-service.example", "s1", OTHER),
      (await signed()).replace("Thank you", "Pay here"),
      await nodemailerSign(raw("Other <other@lichtgrat.example>"), "lichtgrat.example", "s1", KEY),
      `Authentication-Results: mx.provider.example; dmarc=fail header.from=lichtgrat.example\r\n${await signed()}`,
    ];
    const ids: string[] = [];
    for (let i = 0; i < cases.length; i++) ids.push(await w.seed(unspoken));
    const junk = new Map(cases.map((c, i) => [i, c]));
    const first = await run(w, junk);
    expect(first.moved).toBe(0);
    expect([...first.fetched].sort()).toEqual([0, 1, 2, 3, 4]);
    expect(first.asked).toEqual([]);
    for (const id of ids) expect((await w.stateOf(id)).desiredFolder).toBe(SPAM);
    expect((await run(w, junk, { at: new Date(NOW.getTime() + JUNK_LIFT_EVERY_MS) })).fetched).toEqual([]);
  });

  it("nothing is read again without a rule, with no lookup time left, or under a renumbered folder", async () => {
    const w = await world();
    const stranger = await w.seed({ ...unspoken, fromAddress: "win@prize.example" });
    expect(await run(w, new Map([[0, await signed()]]))).toMatchObject({ moved: 0, fetched: [], asked: [] });
    const id = await w.seed(unspoken);
    const junk = new Map([[1, await signed()]]);
    const later = (n: number) => new Date(NOW.getTime() + n * JUNK_LIFT_EVERY_MS);
    expect(await run(w, junk, { at: later(1), budgetMs: 0 })).toMatchObject({
      moved: 0,
      fetched: [],
      asked: [],
    });
    expect(await run(w, junk, { at: later(2), epoch: "9" })).toMatchObject({ moved: 0, asked: [] });
    expect(
      await run(w, junk, { at: later(3), dead: true }),
      "a name server that does not answer",
    ).toMatchObject({ moved: 0 });
    expect(await run(w, junk, { at: new Date(later(3).getTime() + 1) }), "not before the hour").toMatchObject(
      { fetched: [] },
    );
    expect(await run(w, junk, { at: later(4) }), "and asked again after it").toMatchObject({ moved: 1 });
    expect((await w.stateOf(id)).desiredFolder).toBe("ohmail/News");
    expect((await w.stateOf(stranger)).desiredFolder).toBe(SPAM);
  });

  it("reads a bounded number in one run", async () => {
    const w = await world();
    const junk = new Map<number, string>();
    for (let i = 0; i < JUNK_SIGNATURES_PER_RUN + 2; i++) {
      await w.seed(unspoken);
      junk.set(i, raw());
    }
    expect((await run(w, junk)).fetched).toHaveLength(JUNK_SIGNATURES_PER_RUN);
    expect((await run(w, junk, { at: new Date(NOW.getTime() + JUNK_LIFT_EVERY_MS) })).fetched).toHaveLength(
      2,
    );
  });
});
