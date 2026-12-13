import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq } from "drizzle-orm";
import { brandDialect } from "../src/dialect/index.js";
import { runMigrations } from "../src/admin.js";
import { PG_TEST_URL, realPgAvailable } from "../src/testing.js";
import {
  accounts, changeLog, folderState, messageStates, statePreference, type LedgerTx, mailboxes, messages, needsActionLetters, needsActionExclusions,
  addNeedsActionExclusion, closeMovedNeedsActionLifts, excludeNeedsActionSender, includeNeedsActionSender,
  openNeedsActionLifts, putNeedsActionCopy, readNeedsActionExclusions, readNeedsActionLiftPlaces,
  readNeedsActionRepeats, readNeedsActionScreenedSince, readNeedsActionSince, readStandingNeedsActionLifts, recentNeedsActionDomains,
  recordNeedsActionAnswer, removeNeedsActionExclusion, reopenNeedsAction, resolveNeedsAction, setNeedsAction,
  setNeedsActionScreened, turnNeedsActionOff, undoNeedsActionOff, NEEDS_ACTION_EXCLUSIONS_MAX, type Tx,
} from "../src/index.js";
import { schema } from "../src/cloud.js";

/**
 * ACTION's store (Needs action in code), on REAL POSTGRES: the switch and its watermark, the Excluded list,
 * Done, Not action and Move on a lift, an exclusion by hand, Off in one transaction, and the Undo of each.
 * Every write that opens or closes a lift records the letter's change in the same transaction.
 */

const AVAILABLE = await realPgAvailable();

describe.skipIf(!AVAILABLE)("NEEDS ACTION — the store", () => {
  let db: Tx;
  let maxParams = 0;
  let reads = 0;

  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    const sql = postgres(PG_TEST_URL, { max: 4, onnotice: () => {} });
    db = brandDialect(drizzle(sql, { schema, logger: { logQuery: (query, params) => { if (query.startsWith("select")) reads++; maxParams = Math.max(maxParams, params.length); } } }), "pg") as unknown as Tx;
  }, 120_000);

  async function account(): Promise<{ accountId: string; mailboxId: string }> {
    const accountId = randomUUID();
    await db.insert(accounts).values({ id: accountId, name: `nas-${accountId.slice(0, 8)}` });
    const [mb] = await db.insert(mailboxes).values({
      accountId, provider: "imap", address: `me-${accountId.slice(0, 8)}@home.example`,
    }).returning();
    return { accountId, mailboxId: mb!.id };
  }

  /** A letter the check said yes to, from `from`, standing in `place`. */
  async function lifted(
    a: { accountId: string; mailboxId: string }, from: string, domain: string,
    o: { place?: string; matter?: string; unread?: boolean } = {},
  ): Promise<string> {
    await setNeedsAction(db, a.accountId, true, new Date(Date.now() - 60_000));
    const place = o.place ?? "ohmail/News";
    const [m] = await db.insert(messages).values({
      accountId: a.accountId, mailboxId: a.mailboxId, bodyHash: randomUUID(), dedupKey: `nas:${randomUUID()}`,
      subject: "Your card was declined", fromAddress: from, snippet: "", unread: o.unread ?? true,
    }).returning();
    await db.insert(folderState).values({
      accountId: a.accountId, messageId: m!.id, desiredFolder: place, observedFolder: place, lastSetBy: "us",
    });
    await db.insert(needsActionLetters).values({
      accountId: a.accountId, messageId: m!.id, domain, verdict: "pending", matter: o.matter ?? null,
    });
    await recordNeedsActionAnswer(db, {
      accountId: a.accountId, messageId: m!.id, yes: true, reason: "Update the card", deadline: null, place,
    });
    return m!.id;
  }

  const rowOf = async (id: string) =>
    (await db.select().from(needsActionLetters).where(eq(needsActionLetters.messageId, id)))[0]!;

  const changesOf = async (accountId: string, id: string) => (await db.select().from(changeLog)
    .where(and(eq(changeLog.accountId, accountId), eq(changeLog.entityId, id)))).length;

  const host = "studio.example.invalid";
  const sender = ["billing", host].join(String.fromCharCode(64));

  it("refuses a full list before any settlement or change", async () => {
    const a = await account();
    const id = await lifted(a, sender, sender);
    await db.insert(needsActionExclusions).values(Array.from({ length: NEEDS_ACTION_EXCLUSIONS_MAX }, (_, i) =>
      ({ accountId: a.accountId, value: "blocked-" + i + ".invalid", learned: false })));
    const before = await changesOf(a.accountId, id);
    const settings = await changesOf(a.accountId, a.accountId);
    expect(await excludeNeedsActionSender(db, a.accountId, host)).toMatchObject({ added: false });
    expect(await resolveNeedsAction(db, a.accountId, id, "not_action")).toEqual({
      resolved: false, full: true, excluded: null, settledAt: null, returned: [],
    });
    expect((await rowOf(id)).outcome).toBeNull();
    expect(await changesOf(a.accountId, id)).toBe(before);
    expect(await changesOf(a.accountId, a.accountId)).toBe(settings);
    expect((await db.select().from(messages).where(eq(messages.id, id)))[0]!.unread).toBe(true);
  });

  it("filters Off Undo against current exclusions and touches only restored letters", async () => {
    const a = await account();
    const id = await lifted(a, sender, sender);
    const other = await lifted(a, sender + ".other", sender + ".other", { place: "ohmail/Receipts" });
    const off = await turnNeedsActionOff(db, a.accountId);
    await excludeNeedsActionSender(db, a.accountId, host);
    const before = await changesOf(a.accountId, id);
    expect(await undoNeedsActionOff(db, a.accountId, { ...off, since: off.since! })).toEqual([other]);
    expect(await changesOf(a.accountId, id)).toBe(before);
    expect(await openNeedsActionLifts(db, a.accountId)).toEqual([other]);
    expect(await readNeedsActionExclusions(db, a.accountId)).toEqual([{ value: host, learned: false }]);
  });

  it("gives only the winning insertion an Undo, even with a frozen clock", async () => {
    const a = await account();
    const id = await lifted(a, sender, sender);
    const now = new Date();
    const both = await Promise.all([1, 2].map(() => excludeNeedsActionSender(db, a.accountId, host, now)));
    expect(both.filter(r => r.held)).toHaveLength(1);
    const first = both.find(r => !r.held)!;
    expect(first.returned.map(r => r.messageId)).toEqual([id]);
    await includeNeedsActionSender(db, a.accountId, host);
    const second = await excludeNeedsActionSender(db, a.accountId, host, now);
    expect(second.settledAt).not.toEqual(first.settledAt);
    expect(await includeNeedsActionSender(db, a.accountId, host, first.settledAt)).toEqual([]);
    expect(await readNeedsActionExclusions(db, a.accountId)).toHaveLength(1);
    expect(await includeNeedsActionSender(db, a.accountId, host, second.settledAt)).toEqual([]);
    expect((await rowOf(id)).outcome).toBe("not_action");
  });

  it("keeps a learned exclusion on manual Undo and honors an overlapping host on press Undo", async () => {
    const a = await account();
    const id = await lifted(a, sender, sender);
    const r = await resolveNeedsAction(db, a.accountId, id, "not_action");
    expect(await includeNeedsActionSender(db, a.accountId, sender, r.settledAt)).toEqual([]);
    expect(await readNeedsActionExclusions(db, a.accountId)).toEqual([{value: sender, learned: true}]);
    await excludeNeedsActionSender(db, a.accountId, host);
    expect(await reopenNeedsAction(db, a.accountId, id, r.settledAt!)).toEqual([]);
    expect(await openNeedsActionLifts(db, a.accountId)).toEqual([]);
    expect(await readNeedsActionExclusions(db, a.accountId)).toEqual([{value: host, learned: false}]);
  });

  it("rejects old press and sender Undo through Off and a fresh On", async () => {
    const a = await account();
    const id = await lifted(a, sender, sender);
    const other = await lifted(a, sender + ".other", sender + ".other");
    const now = new Date();
    const r = await resolveNeedsAction(db, a.accountId, id, "not_action", now);
    const manual = await excludeNeedsActionSender(db, a.accountId, host + ".other", now);
    await turnNeedsActionOff(db, a.accountId, now);
    for (const on of [false, true]) {
      if (on) await setNeedsAction(db, a.accountId, true, now);
      expect(await reopenNeedsAction(db, a.accountId, id, r.settledAt!)).toBe(false);
      expect(await includeNeedsActionSender(db, a.accountId, host + ".other", manual.settledAt)).toEqual([]);
      expect(await readNeedsActionExclusions(db, a.accountId)).toHaveLength(2);
      expect((await rowOf(other)).outcome).toBe("not_action");
    }
  });

  it("bounds parameters and summaries over multiple pages of sender and Off changes", async () => {
    const a = await account();
    const ids = Array.from({ length: 225 }, () => randomUUID()).sort();
    const pressed = ids.at(-1)!;
    await setNeedsAction(db, a.accountId, true);
    await db.insert(messages).values(ids.map(id => ({ ...a, id, bodyHash: id, dedupKey: id, subject: "Invoice", snippet: "", fromAddress: sender })));
    await db.insert(needsActionLetters).values(ids.map(messageId => ({ accountId: a.accountId, messageId, domain: sender,
      verdict: "yes" as const, place: messageId === pressed ? "ohmail/Receipts" : "ohmail/News" })));
    await resolveNeedsAction(db, a.accountId, ids[0]!, "done");
    maxParams = 0;
    const summaries: { count: number; places: string[] }[] = [];
    const compact = { limit: 2, summary: (value: typeof summaries[number]) => summaries.push(value) };
    const r = await resolveNeedsAction(db, a.accountId, pressed, "not_action", new Date(), compact);
    expect(r.returned).toHaveLength(2);
    expect(r.returned[0]!.messageId).toBe(pressed);
    const saved = r.settledAt!.toISOString();
    expect(await reopenNeedsAction(db, a.accountId, pressed, new Date(saved), new Date(), compact)).toHaveLength(2);
    const off = await turnNeedsActionOff(db, a.accountId, new Date(), compact);
    expect(off.returned).toHaveLength(2);
    expect(await undoNeedsActionOff(db, a.accountId, { ...off, since: off.since! }, new Date(), compact)).toHaveLength(2);
    expect(summaries).toHaveLength(4);
    for (const summary of summaries) {
      expect(summary.count).toBe(ids.length);
      expect(summary.places.sort()).toEqual(["ohmail/News", "ohmail/Receipts"]);
    }
    expect(await changesOf(a.accountId, pressed)).toBe(4);
    expect(await openNeedsActionLifts(db, a.accountId)).toHaveLength(ids.length);
    expect(maxParams).toBeLessThan(999);
  });

  it("keeps the generation across a frozen switch edit without any matching mail", async () => {
    const { accountId } = await account();
    const now = new Date();
    await setNeedsAction(db, accountId, true, now);
    const first = await excludeNeedsActionSender(db, accountId, host, now);
    await includeNeedsActionSender(db, accountId, host);
    await setNeedsActionScreened(db, accountId, true, now);
    const second = await excludeNeedsActionSender(db, accountId, host, now);
    expect(second.settledAt).not.toEqual(first.settledAt);
    await includeNeedsActionSender(db, accountId, host, first.settledAt);
    expect(await readNeedsActionExclusions(db, accountId)).toHaveLength(1);
    await setNeedsAction(db, accountId, false, now);
    await setNeedsAction(db, accountId, true, now);
    await includeNeedsActionSender(db, accountId, host, second.settledAt);
    expect(await readNeedsActionExclusions(db, accountId)).toHaveLength(1);
  });

  it("never lets another preference rewind an exclusion without matching mail", async () => {
    const { accountId } = await account();
    const now = new Date();
    await setNeedsAction(db, accountId, true, now);
    const first = await excludeNeedsActionSender(db, accountId, host, now);
    await includeNeedsActionSender(db, accountId, host);
    await db.transaction(tx => statePreference(tx as unknown as LedgerTx, accountId, "subject", "head", now));
    const second = await excludeNeedsActionSender(db, accountId, host, now);
    await includeNeedsActionSender(db, accountId, host, first.settledAt);
    expect(await readNeedsActionExclusions(db, accountId)).toHaveLength(1);
    expect(second.settledAt).not.toEqual(first.settledAt);
    await includeNeedsActionSender(db, accountId, host, second.settledAt);
    expect(await readNeedsActionExclusions(db, accountId)).toEqual([]);
  });

  for (const resume of ["restore", "enable"]) {
    it("rejects a stamp issued while Off after " + resume, async () => {
      const { accountId } = await account();
      const start = Date.now();
      const at = (n: number) => new Date(start + (resume === "restore" ? n * 1000 : 0));
      const since = await setNeedsAction(db, accountId, true, at(0));
      const off = await turnNeedsActionOff(db, accountId, at(1));
      const inactive = await excludeNeedsActionSender(db, accountId, host, at(2));
      if (resume === "restore") {
        expect(await undoNeedsActionOff(db, accountId, { ...off, since: since! }, at(3))).toEqual([]);
        expect(await readNeedsActionSince(db, accountId)).toEqual(since);
      } else await setNeedsAction(db, accountId, true, at(3));
      await includeNeedsActionSender(db, accountId, host, inactive.settledAt, at(4));
      expect(await readNeedsActionExclusions(db, accountId)).toHaveLength(1);
      await includeNeedsActionSender(db, accountId, host);
      expect(await readNeedsActionExclusions(db, accountId)).toEqual([]);
    });
  }

  for (const action of ["off", "manual", "not_action"]) {
    it("a parked lift never suppresses the standing one on Undo of " + action, async () => {
      const a = await account();
      const matter = "billing";
      const [parked, standing] = (await Promise.all([1, 2].map(() => lifted(a, sender, sender, { matter })))).sort() as [string, string];
      await db.insert(messageStates).values({ accountId: a.accountId, messageId: parked, state: "set_aside" });
      const visible = async () => (await readStandingNeedsActionLifts(db, a.accountId, { matter, messageId: randomUUID() })).map(r => r.messageId);
      expect(await visible()).toEqual([standing]);
      const before = await changesOf(a.accountId, standing);
      if (action === "off") {
        const off = await turnNeedsActionOff(db, a.accountId);
        await undoNeedsActionOff(db, a.accountId, { ...off, since: off.since! });
      } else if (action === "manual") {
        const manual = await excludeNeedsActionSender(db, a.accountId, host);
        await includeNeedsActionSender(db, a.accountId, host, manual.settledAt);
      } else {
        const press = await resolveNeedsAction(db, a.accountId, standing, "not_action");
        await reopenNeedsAction(db, a.accountId, standing, press.settledAt!);
      }
      expect(await visible()).toEqual([standing]);
      expect(await changesOf(a.accountId, standing)).toBe(before + 2);
      expect((await rowOf(parked)).outcome).toBeNull();
    });
  }

  it("turning on stamps the watermark once; off clears it", async () => {
    const { accountId } = await account();
    expect(await readNeedsActionSince(db, accountId)).toBeNull();
    const first = new Date(Date.now() - 60_000);
    await setNeedsAction(db, accountId, true, first);
    await setNeedsAction(db, accountId, true, new Date());
    expect((await readNeedsActionSince(db, accountId))!.getTime()).toBe(first.getTime());
    await setNeedsAction(db, accountId, false);
    expect(await readNeedsActionSince(db, accountId)).toBeNull();
  });

  it("adds and removes Excluded senders, idempotently, up to the cap", async () => {
    const { accountId } = await account();
    expect(await addNeedsActionExclusion(db, accountId, "paperbird.example")).toBe(true);
    expect(await addNeedsActionExclusion(db, accountId, "paperbird.example")).toBe(true);
    expect(await addNeedsActionExclusion(db, accountId, "one@other.example")).toBe(true);
    expect((await readNeedsActionExclusions(db, accountId)).map((e) => e.value).sort())
      .toEqual(["one@other.example", "paperbird.example"]);
    await removeNeedsActionExclusion(db, accountId, "paperbird.example");
    expect((await readNeedsActionExclusions(db, accountId)).map((e) => e.value)).toEqual(["one@other.example"]);
    for (let i = 1; i < NEEDS_ACTION_EXCLUSIONS_MAX; i++) await addNeedsActionExclusion(db, accountId, `s${i}.example`);
    expect(await addNeedsActionExclusion(db, accountId, "one-too-many.example")).toBe(false);
  });

  it("Done keeps the lift in Action, tells every device, and a second press changes nothing", async () => {
    const a = await account();
    const id = await lifted(a, "billing@paperbird.example", "billing@paperbird.example");
    const before = await changesOf(a.accountId, id);
    const settledAt = new Date(Date.now() + 1000);
    expect(await resolveNeedsAction(db, a.accountId, id, "done", settledAt))
      .toEqual({ resolved: true, excluded: null, settledAt, returned: [] });
    expect(await changesOf(a.accountId, id)).toBe(before + 1);
    // Done is not gone: the letter stays in Action (under Earlier once read).
    expect(await openNeedsActionLifts(db, a.accountId)).toEqual([id]);
    // A second device's press finds it Done: no stamp, so nothing for its Undo to name.
    expect(await resolveNeedsAction(db, a.accountId, id, "done"))
      .toEqual({ resolved: false, excluded: null, settledAt: null, returned: [] });
    const reopenedAt = new Date(Date.now() + 2000);
    expect(await reopenNeedsAction(db, a.accountId, id, settledAt, reopenedAt)).toEqual([id]);
    // Open again under a new stamp, which tells a device that settled it before to show it again.
    expect(await rowOf(id)).toMatchObject({ outcome: null, resolvedAt: null, openedAt: reopenedAt });
  });

  it("an Undo reopens only the settlement it names: never another device's, never a later one", async () => {
    const a = await account();
    const id = await lifted(a, "billing@paperbird.example", "billing@paperbird.example");
    const t = (n: number) => new Date(Date.now() + n * 1000);
    const first = (await resolveNeedsAction(db, a.accountId, id, "done", t(1))).settledAt!;
    expect(await reopenNeedsAction(db, a.accountId, id, first, t(2))).toEqual([id]);
    const second = (await resolveNeedsAction(db, a.accountId, id, "done", t(3))).settledAt!;
    // The first press's Undo, sent late, finds the second settlement and leaves it alone.
    expect(await reopenNeedsAction(db, a.accountId, id, first, t(4))).toBe(false);
    expect(await rowOf(id)).toMatchObject({ outcome: "done", resolvedAt: second });
  });

  it("Not action excludes the address and returns every standing letter of it in the same press", async () => {
    const a = await account();
    const from = "alerts@paperbird.example";
    const pressed = await lifted(a, from, from, { place: "ohmail/Receipts" });
    const second = await lifted(a, from, from, { place: "ohmail/News" });
    const read = await lifted(a, from, from, { place: "ohmail/News", unread: false });
    await resolveNeedsAction(db, a.accountId, read, "done");
    const other = await lifted(a, "billing@paperbird.example", "billing@paperbird.example");
    const before = await changesOf(a.accountId, second);
    const at = new Date(Date.now() + 1000);
    const r = await resolveNeedsAction(db, a.accountId, pressed, "not_action", at);
    expect(r).toMatchObject({ resolved: true, excluded: from, settledAt: at });
    // The pressed letter first, then the rest of that address, Done ones included; never another address.
    expect(r.returned[0]).toEqual({ messageId: pressed, place: "ohmail/Receipts" });
    expect(r.returned.map((x) => x.messageId).sort()).toEqual([pressed, second, read].sort());
    expect(await openNeedsActionLifts(db, a.accountId)).toEqual([other]);
    expect(await changesOf(a.accountId, second)).toBe(before + 1);
    expect(await readNeedsActionExclusions(db, a.accountId)).toEqual([{ value: from, learned: true }]);
    for (const id of [pressed, second, read]) expect((await rowOf(id)).outcome).toBe("not_action");
    // One Undo takes all of it back: the letters and the exclusion.
    expect((await reopenNeedsAction(db, a.accountId, pressed, at)) as string[]).toHaveLength(3);
    expect((await openNeedsActionLifts(db, a.accountId)).sort()).toEqual([pressed, second, read, other].sort());
    expect(await readNeedsActionExclusions(db, a.accountId)).toEqual([]);
  });

  it("an Undo of Not action never removes an exclusion the person added", async () => {
    const a = await account();
    const id = await lifted(a, "a@paperbird.example", "a@paperbird.example");
    await addNeedsActionExclusion(db, a.accountId, "paperbird.example");
    const { settledAt, excluded } = await resolveNeedsAction(db, a.accountId, id, "not_action");
    expect(excluded).toBe("a@paperbird.example");
    await reopenNeedsAction(db, a.accountId, id, settledAt!);
    expect(await readNeedsActionExclusions(db, a.accountId)).toEqual([{ value: "paperbird.example", learned: false }]);
  });

  it("excluding a host by hand returns every standing letter it covers, and its Undo brings them back", async () => {
    const a = await account();
    const top = await lifted(a, "a@paperbird.example", "a@paperbird.example");
    const sub = await lifted(a, "b@mail.paperbird.example", "b@mail.paperbird.example");
    const near = await lifted(a, "c@otherpaperbird.example", "c@otherpaperbird.example");
    const at = new Date(Date.now() + 1000);
    const r = await excludeNeedsActionSender(db, a.accountId, "paperbird.example", at);
    expect(r.added).toBe(true);
    expect(r.returned.map((x) => x.messageId).sort()).toEqual([top, sub].sort());
    expect(await openNeedsActionLifts(db, a.accountId)).toEqual([near]);
    expect((await includeNeedsActionSender(db, a.accountId, "paperbird.example", r.settledAt)).sort()).toEqual([top, sub].sort());
    expect((await openNeedsActionLifts(db, a.accountId)).sort()).toEqual([top, sub, near].sort());
    expect(await readNeedsActionExclusions(db, a.accountId)).toEqual([]);
  });

  it("an address excluded by hand returns that address only; × without a stamp reopens nothing", async () => {
    const a = await account();
    const one = await lifted(a, "a@paperbird.example", "a@paperbird.example");
    const two = await lifted(a, "b@paperbird.example", "b@paperbird.example");
    const r = await excludeNeedsActionSender(db, a.accountId, "a@paperbird.example");
    expect(r.returned.map((x) => x.messageId)).toEqual([one]);
    expect(await includeNeedsActionSender(db, a.accountId, "a@paperbird.example")).toEqual([]);
    expect(await openNeedsActionLifts(db, a.accountId)).toEqual([two]);
  });

  it("Off closes every lift in Action in one transaction, touches each letter, and one Undo restores all", async () => {
    const a = await account();
    const since = new Date(Date.now() - 60_000);
    await setNeedsAction(db, a.accountId, true, since);
    const screenedSince = new Date(Date.now() - 30_000);
    await setNeedsActionScreened(db, a.accountId, true, screenedSince);
    const news = await lifted(a, "a@paperbird.example", "a@paperbird.example", { place: "ohmail/News" });
    const receipts = await lifted(a, "b@paperbird.example", "b@paperbird.example", { place: "ohmail/Receipts" });
    const done = await lifted(a, "c@paperbird.example", "c@paperbird.example", { unread: false });
    await resolveNeedsAction(db, a.accountId, done, "done");
    const gone = await lifted(a, "d@paperbird.example", "d@paperbird.example");
    await resolveNeedsAction(db, a.accountId, gone, "not_action");
    const before = await changesOf(a.accountId, news);
    const at = new Date(Date.now() + 1000);
    const off = await turnNeedsActionOff(db, a.accountId, at);
    expect(off.settledAt).toEqual(at);
    expect(off.since).toEqual(since);
    expect(off.screenedSince).toEqual(screenedSince);
    expect(off.returned.map((r) => r.messageId).sort()).toEqual([news, receipts, done].sort());
    expect(await openNeedsActionLifts(db, a.accountId)).toEqual([]);
    expect(await changesOf(a.accountId, news)).toBe(before + 1);
    expect(await readNeedsActionSince(db, a.accountId)).toBeNull();
    expect(await readNeedsActionScreenedSince(db, a.accountId)).toBeNull();
    // A Not action closed before Off stays closed; Off's own closures carry Off's stamp.
    expect((await rowOf(gone)).outcome).toBe("not_action");
    expect(await rowOf(news)).toMatchObject({ outcome: "off", resolvedAt: at });
    // A press's Undo cannot reopen what Off closed.
    expect(await reopenNeedsAction(db, a.accountId, news, at)).toBe(false);
    const undone = await undoNeedsActionOff(db, a.accountId, { settledAt: at, since, screenedSince });
    expect(undone!.sort()).toEqual([news, receipts, done].sort());
    expect(await readNeedsActionSince(db, a.accountId)).toEqual(since);
    expect(await readNeedsActionScreenedSince(db, a.accountId)).toEqual(screenedSince);
    expect((await openNeedsActionLifts(db, a.accountId)).sort()).toEqual([news, receipts, done].sort());
  });

  it("an Undo of Off is refused once the switch was turned on again: that On stands", async () => {
    const a = await account();
    const since = new Date(Date.now() - 60_000);
    await setNeedsAction(db, a.accountId, true, since);
    const id = await lifted(a, "a@paperbird.example", "a@paperbird.example");
    const off = await turnNeedsActionOff(db, a.accountId);
    const again = new Date();
    await setNeedsAction(db, a.accountId, true, again);
    expect(await undoNeedsActionOff(db, a.accountId, { settledAt: off.settledAt, since, screenedSince: null })).toBeNull();
    expect((await readNeedsActionSince(db, a.accountId))!.getTime()).toBe(again.getTime());
    expect((await rowOf(id)).outcome).toBe("off");
  });

  it("only an UNREAD lift not yet Done holds a repeat of its matter back", async () => {
    const a = await account();
    const matter = "alerts@paperbird.example disk almost full";
    const unread = await lifted(a, "alerts@paperbird.example", "alerts@paperbird.example", { matter });
    const probe = { messageId: randomUUID(), matter };
    expect((await readStandingNeedsActionLifts(db, a.accountId, probe)).map((l) => l.messageId)).toEqual([unread]);
    // Read: it no longer holds the repeat back.
    await db.update(messages).set({ unread: false }).where(eq(messages.id, unread));
    expect(await readStandingNeedsActionLifts(db, a.accountId, probe)).toEqual([]);
    // Done: neither.
    await db.update(messages).set({ unread: true }).where(eq(messages.id, unread));
    await resolveNeedsAction(db, a.accountId, unread, "done");
    expect(await readStandingNeedsActionLifts(db, a.accountId, probe)).toEqual([]);
  });

  it("rechecks a selected move after a restore, a fresh move or another folder revision", async () => {
    const a = await account();
    const id = await lifted(a, sender, sender);
    const before = new Date(Date.now() - 600_000);
    const old = new Date(Date.now() - 3_600_000);
    const changes = await changesOf(a.accountId, id);
    for (const [folder, at] of [["ohmail/Reads", old], ["Archive", new Date()], ["INBOX", new Date(old.getTime() + 1)]] as const) {
      await db.update(folderState).set({ desiredFolder: "INBOX", updatedAt: old }).where(eq(folderState.messageId, id));
      await db.transaction(async first => {
        const selected = await readNeedsActionLiftPlaces(first, a.accountId, before, 200, true);
        expect(selected.map(r => r.messageId)).toEqual([id]);
        await db.transaction(async other => {
          await other.update(folderState).set({ desiredFolder: folder, updatedAt: at }).where(eq(folderState.messageId, id));
        });
        expect(await closeMovedNeedsActionLifts(first, a.accountId, [id], new Date(), { before, selected })).toBe(0);
      });
      expect((await rowOf(id)).outcome).toBeNull();
      expect(await changesOf(a.accountId, id)).toBe(changes);
    }
    const selected = await readNeedsActionLiftPlaces(db, a.accountId, before, 200, true);
    await db.transaction(async busy => {
      await busy.update(folderState).set({ desiredFolder: "Archive" }).where(eq(folderState.messageId, id));
      expect(await closeMovedNeedsActionLifts(db, a.accountId, [id], new Date(), { before, selected })).toBe(0);
    });
    expect(await changesOf(a.accountId, id)).toBe(changes);
  });

  async function standingPage() {
    const a = await account();
    const ids = Array.from({ length: 201 }, () => randomUUID()).sort();
    const old = new Date(Date.now() - 3_600_000);
    await db.insert(messages).values(ids.map(id => ({ ...a, id, bodyHash: id, dedupKey: id, subject: "Invoice",
      snippet: "", fromAddress: sender, unread: true, arrivedAt: old, date: old })));
    await db.insert(folderState).values(ids.map(messageId => ({ accountId: a.accountId, messageId, desiredFolder: "ohmail/Reads",
      observedFolder: "ohmail/Reads", lastSetBy: "us", updatedAt: old })));
    await db.insert(needsActionLetters).values(ids.map(messageId => ({ accountId: a.accountId, messageId,
      domain: sender, verdict: "yes" as const, place: "ohmail/News", matter: messageId })));
    return { a, ids, old };
  }

  it("finds a moved lift beyond two hundred standing News aliases", async () => {
    const { a, ids } = await standingPage();
    const last = ids.at(-1)!;
    await db.update(folderState).set({ desiredFolder: "Archive" }).where(eq(folderState.messageId, last));
    reads = 0;
    const page = await readNeedsActionLiftPlaces(db, a.accountId, new Date(), 200, true);
    expect(page.map(r => r.messageId)).toEqual([last]);
    expect(reads).toBe(1);
    expect(await closeMovedNeedsActionLifts(db, a.accountId, [last], new Date(), { selected: page, before: new Date() })).toBe(1);
  });

  it("finds a releasable repeat beyond two hundred blocked matters in one read", async () => {
    const { a, ids, old } = await standingPage();
    const repeats = ids.map(() => randomUUID()).sort();
    await db.insert(messages).values(repeats.map(id => ({ ...a, id, bodyHash: id, dedupKey: id,
      subject: "Repeat", snippet: "", fromAddress: sender, arrivedAt: new Date(), date: new Date() })));
    await db.insert(needsActionLetters).values(repeats.map((messageId, i) => ({ accountId: a.accountId, messageId,
      domain: sender, verdict: "skipped" as const, reason: "repeat", matter: ids[i] })));
    await db.update(messages).set({ unread: false }).where(eq(messages.id, ids.at(-1)!));
    reads = 0;
    expect((await readNeedsActionRepeats(db, a.accountId, old)).map(r => r.messageId)).toEqual([repeats.at(-1)]);
    expect(reads).toBe(1);
  });

  it("reads the lifts whose letter's place last changed a while ago, and closes them as moved", async () => {
    const a = await account();
    const left = await lifted(a, "a@paperbird.example", "a@paperbird.example", { place: "ohmail/News" });
    const stays = await lifted(a, "b@paperbird.example", "b@paperbird.example", { place: "ohmail/News" });
    const old = new Date(Date.now() - 3_600_000);
    await db.update(folderState).set({ desiredFolder: "INBOX", updatedAt: old }).where(eq(folderState.messageId, left));
    await db.update(folderState).set({ updatedAt: old }).where(eq(folderState.messageId, stays));
    const places = await readNeedsActionLiftPlaces(db, a.accountId, new Date(Date.now() - 600_000));
    expect(places.map((p) => [p.messageId, p.folder]).sort()).toEqual([[left, "INBOX"], [stays, "ohmail/News"]].sort());
    const before = await changesOf(a.accountId, left);
    expect(await closeMovedNeedsActionLifts(db, a.accountId, [left])).toBe(1);
    expect((await rowOf(left)).outcome).toBe("moved");
    expect(await changesOf(a.accountId, left)).toBe(before + 1);
    // A recent change is not read yet: a move's own Undo can still put it back.
    expect(await readNeedsActionLiftPlaces(db, a.accountId, new Date(Date.now() - 7_200_000))).toEqual([]);
  });

  it("Move to its own place closes the lift as moved, and its Undo reopens it", async () => {
    const a = await account();
    const id = await lifted(a, "a@paperbird.example", "a@paperbird.example", { place: "ohmail/Receipts" });
    const r = await resolveNeedsAction(db, a.accountId, id, "moved");
    expect(r).toMatchObject({ resolved: true, excluded: null, returned: [{ messageId: id, place: "ohmail/Receipts" }] });
    expect(await openNeedsActionLifts(db, a.accountId)).toEqual([]);
    expect(await reopenNeedsAction(db, a.accountId, id, r.settledAt!)).toEqual([id]);
  });

  it("one account's press never reaches another's letter", async () => {
    const a = await account();
    const b = await account();
    const id = await lifted(a, "a@paperbird.example", "paperbird.example");
    expect((await resolveNeedsAction(db, b.accountId, id, "done")).resolved).toBe(false);
    const { settledAt } = await resolveNeedsAction(db, a.accountId, id, "done");
    expect(await reopenNeedsAction(db, b.accountId, id, settledAt!)).toBe(false);
    expect(await excludeNeedsActionSender(db, b.accountId, "paperbird.example")).toMatchObject({ returned: [] });
    expect((await turnNeedsActionOff(db, b.accountId)).returned).toEqual([]);
    const [row] = await db.select().from(needsActionLetters).where(eq(needsActionLetters.messageId, id));
    // Settled by its own account only; the other account's Undo reopened nothing.
    expect(row!.outcome).toBe("done");
  });

  it("offers the domains checked lately, newest first, without the excluded ones", async () => {
    const a = await account();
    await lifted(a, "a@first.example", "first.example");
    await lifted(a, "b@second.example", "second.example");
    await lifted(a, "c@third.example", "third.example");
    await addNeedsActionExclusion(db, a.accountId, "second.example");
    expect(await recentNeedsActionDomains(db, a.accountId)).toEqual(expect.arrayContaining(["first.example", "third.example"]));
    expect(await recentNeedsActionDomains(db, a.accountId)).not.toContain("second.example");
  });

  it("a paired install's copy follows the record: written with the field, gone without it", async () => {
    const a = await account();
    const [m] = await db.insert(messages).values({
      accountId: a.accountId, mailboxId: a.mailboxId, bodyHash: randomUUID(), dedupKey: `nas:${randomUUID()}`,
      subject: "s", fromAddress: "billing@Paperbird.example", snippet: "",
    }).returning();
    const of = { accountId: a.accountId, messageId: m!.id, domain: "paperbird.example" };
    await putNeedsActionCopy(db, of, { reason: "Pay the invoice", deadline: "2026-12-24", place: "ohmail/News" });
    const [row] = await db.select().from(needsActionLetters).where(eq(needsActionLetters.messageId, m!.id));
    expect(row).toMatchObject({
      verdict: "yes", reason: "Pay the invoice", deadline: "2026-12-24", outcome: null, domain: "paperbird.example",
      place: "ohmail/News",
    });
    await putNeedsActionCopy(db, of, undefined);
    expect(await db.select().from(needsActionLetters).where(eq(needsActionLetters.messageId, m!.id))).toEqual([]);
  });
});
