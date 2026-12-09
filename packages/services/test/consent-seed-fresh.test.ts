import { accountOfMessage } from "@trafficflow/db";
import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { accountSettings, mailboxes, messageBodies, messageInstances, messages, rules } from "@trafficflow/db";
import { buildSeedReview, confirmSeed } from "../src/consent-seed.js";
import { makeCtx, seedMessage } from "./helpers.js";

/**
 * WHO THE REVIEW HAS NOT ASKED ABOUT YET. The review is answered once, and Sent history keeps arriving after the
 * answer: a second mailbox's Sent folder still importing, a mailbox connected later. `fresh` marks the people only
 * that later-stored history names, so the review can come back for them alone. Somebody the answered review already
 * showed is not asked again, and writing that counts by itself (after the mailbox's consent point) asks nothing.
 */
type World = Awaited<ReturnType<typeof makeCtx>>;

const ANSWERED = new Date("2026-07-20T10:00:00Z");
const BEFORE_ANSWER = new Date("2026-07-20T09:00:00Z");
const AFTER_ANSWER = new Date("2026-07-22T09:00:00Z");
const LONG_AGO = new Date("2026-03-01T09:00:00Z");

/** One of the account's own sent messages to `to`, written at `written` and stored by the import at `stored`. */
async function sent(
  w: World, mailboxId: string, from: string, to: string, at: { written: Date; stored: Date }, folder = "Sent",
): Promise<string> {
  const id = await seedMessage(w.db, w.accountId, mailboxId, { from, folder, subject: "a note", date: at.written });
  await w.db.update(messages).set({ createdAt: at.stored, arrivedAt: at.written }).where(eq(messages.id, id));
  await w.db.insert(messageBodies).values({ messageId: id, accountId: accountOfMessage(id), headers: { to: [to] } });
  return id;
}

const A = "mila@lichtgrat.example";
const B = "mila@second.example";

async function secondMailbox(w: World, connected: Date): Promise<string> {
  const [mb] = await w.db.insert(mailboxes)
    .values({ accountId: w.accountId, provider: "imap", address: B, createdAt: connected }).returning();
  return mb!.id;
}

const freshOf = async (w: World): Promise<Record<string, boolean | undefined>> =>
  Object.fromEntries((await buildSeedReview(w.ctx)).candidates.map((c) => [c.address, c.fresh]));

describe("the sent-mail review marks the people it has not asked about", () => {
  it("includes mail from an alias in the mailbox's resolved Sent folder", async () => {
    const w = await makeCtx();
    const folder = "Sent with this provider";
    const alias = ["alias", "fixture.invalid"].join("@");
    const correspondent = ["reader", "correspondence.invalid"].join("@");
    const unrelated = ["other", "correspondence.invalid"].join("@");
    const at = { written: LONG_AGO, stored: BEFORE_ANSWER };
    await w.db.update(mailboxes).set({ sentFolder: folder }).where(eq(mailboxes.id, w.mailboxId));
    await sent(w, w.mailboxId, alias, correspondent, at, folder);
    await sent(w, w.mailboxId, alias, unrelated, at, "Archive");
    expect(await freshOf(w)).toEqual({ [correspondent]: true });
  });

  it("counts a letter once when extra copies are in Sent and its primary copy is elsewhere", async () => {
    const w = await makeCtx();
    const folder = "Provider Sent";
    const alias = ["alias", "fixture.invalid"].join("@");
    const correspondent = ["reader", "correspondence.invalid"].join("@");
    await w.db.update(mailboxes).set({ sentFolder: folder }).where(eq(mailboxes.id, w.mailboxId));
    const messageId = await sent(w, w.mailboxId, alias, correspondent, { written: LONG_AGO, stored: BEFORE_ANSWER }, "Archive");
    const instance = { accountId: w.accountId, mailboxId: w.mailboxId, messageId, uidvalidity: 1n };
    await w.db.insert(messageInstances).values({ ...instance, folder: "Archive", uid: 1, isPrimary: true });
    expect((await buildSeedReview(w.ctx)).candidates).toHaveLength(0);

    await w.db.insert(messageInstances).values([
      { ...instance, folder, uid: 2 },
      { ...instance, folder, uid: 3 },
    ]);
    const review = await buildSeedReview(w.ctx);
    expect(review.candidates).toMatchObject([{ address: correspondent, messages: 1 }]);
    expect(review.scannedMessages).toBe(1);
  });

  it("offers an older correspondent when its sender address is connected for the first time", async () => {
    const w = await makeCtx();
    const correspondent = ["reader", "correspondence.invalid"].join("@");
    const at = { written: LONG_AGO, stored: BEFORE_ANSWER };
    await w.db.update(mailboxes).set({ createdAt: LONG_AGO }).where(eq(mailboxes.id, w.mailboxId));
    await sent(w, w.mailboxId, B, correspondent, at);
    await w.db.insert(accountSettings).values({ accountId: w.accountId, seedConfirmedAt: ANSWERED });
    expect(await freshOf(w)).toEqual({});

    const connected = await secondMailbox(w, AFTER_ANSWER);
    await sent(w, connected, B, correspondent, { ...at, stored: AFTER_ANSWER });
    expect(await freshOf(w)).toEqual({ [correspondent]: true });
  });

  it("never answered: everybody is still to be asked", async () => {
    const w = await makeCtx();
    await sent(w, w.mailboxId, A, "x@corr.invalid", { written: LONG_AGO, stored: BEFORE_ANSWER });
    expect(await freshOf(w)).toEqual({ "x@corr.invalid": true });
  });

  it("a mailbox connected after the answer brings only the people its own Sent history names", async () => {
    const w = await makeCtx();
    await w.db.update(mailboxes).set({ createdAt: LONG_AGO }).where(eq(mailboxes.id, w.mailboxId));
    await sent(w, w.mailboxId, A, "x@corr.invalid", { written: LONG_AGO, stored: BEFORE_ANSWER });
    await sent(w, w.mailboxId, A, "both@corr.invalid", { written: LONG_AGO, stored: BEFORE_ANSWER });
    await w.db.insert(accountSettings).values({ accountId: w.accountId, seedConfirmedAt: ANSWERED });
    const second = await secondMailbox(w, AFTER_ANSWER);
    await sent(w, second, B, "y@corr.invalid", { written: LONG_AGO, stored: AFTER_ANSWER });
    await sent(w, second, B, "both@corr.invalid", { written: LONG_AGO, stored: AFTER_ANSWER });
    expect(await freshOf(w)).toEqual({
      "x@corr.invalid": false,
      "both@corr.invalid": false,
      "y@corr.invalid": true,
    });
  });

  it("Sent history that finished importing after the answer is asked about (the same mailbox)", async () => {
    const w = await makeCtx();
    await w.db.update(mailboxes).set({ createdAt: LONG_AGO }).where(eq(mailboxes.id, w.mailboxId));
    await w.db.insert(accountSettings).values({ accountId: w.accountId, seedConfirmedAt: ANSWERED });
    await sent(w, w.mailboxId, A, "late@corr.invalid", { written: LONG_AGO, stored: AFTER_ANSWER });
    expect(await freshOf(w)).toEqual({ "late@corr.invalid": true });
  });

  it("writing after the consent point counts by itself and asks nothing", async () => {
    const w = await makeCtx();
    await w.db.update(mailboxes).set({ createdAt: LONG_AGO }).where(eq(mailboxes.id, w.mailboxId));
    await w.db.insert(accountSettings).values({ accountId: w.accountId, seedConfirmedAt: ANSWERED });
    await sent(w, w.mailboxId, A, "new@corr.invalid", { written: AFTER_ANSWER, stored: AFTER_ANSWER });
    expect(await freshOf(w)).toEqual({ "new@corr.invalid": false });
  });

  it("confirming them is the answer: a rule each, and nobody is left to ask about", async () => {
    const w = await makeCtx();
    await w.db.update(mailboxes).set({ createdAt: LONG_AGO }).where(eq(mailboxes.id, w.mailboxId));
    await w.db.insert(accountSettings).values({ accountId: w.accountId, seedConfirmedAt: ANSWERED });
    const second = await secondMailbox(w, AFTER_ANSWER);
    await sent(w, second, B, "y@corr.invalid", { written: LONG_AGO, stored: AFTER_ANSWER });
    await sent(w, second, B, "no@corr.invalid", { written: LONG_AGO, stored: AFTER_ANSWER });
    const out = await confirmSeed(w.ctx, ["y@corr.invalid"]);
    expect(out.rulesCreated).toBe(1);
    const written = await w.db.select({ match: rules.match }).from(rules).where(eq(rules.accountId, w.accountId));
    expect(written.map((r) => r.match)).toEqual(["y@corr.invalid"]);
    // The person left unticked got no rule, and is not asked again: the answer covers what it showed.
    expect(await freshOf(w)).toEqual({ "y@corr.invalid": false, "no@corr.invalid": false });
  });

  /* THE ANSWER COVERS WHAT ITS REVIEW SHOWED, NOT WHAT ARRIVED WHILE IT WAS READ. A review is read, sent mail keeps
     arriving (another mailbox's import), and the person presses later: the people that later mail names were never
     on the list, so the answer's instant is the review's own. */
  it("an answer is as old as the review it answers: sent mail stored after that review is still asked about", async () => {
    const w = await makeCtx();
    await w.db.update(mailboxes).set({ createdAt: LONG_AGO }).where(eq(mailboxes.id, w.mailboxId));
    await sent(w, w.mailboxId, A, "x@corr.invalid", { written: LONG_AGO, stored: BEFORE_ANSWER });
    /* The press is at noon (`makeCtx`'s clock): the list was read an hour before, and mail arrived in between. */
    const readAt = new Date("2026-07-28T11:00:00Z");
    await sent(w, w.mailboxId, A, "meanwhile@corr.invalid", {
      written: LONG_AGO, stored: new Date("2026-07-28T11:30:00Z"),
    });
    await confirmSeed(w.ctx, ["x@corr.invalid"], { reviewedAt: readAt });
    const [row] = await w.db.select({ at: accountSettings.seedConfirmedAt }).from(accountSettings)
      .where(eq(accountSettings.accountId, w.accountId));
    expect(row!.at?.toISOString()).toBe(readAt.toISOString());
    expect(await freshOf(w)).toEqual({ "x@corr.invalid": false, "meanwhile@corr.invalid": true });
  });

  it("a review read more than a week before the press is nobody's list on screen: the press's clock stands", async () => {
    const w = await makeCtx();
    await sent(w, w.mailboxId, A, "x@corr.invalid", { written: LONG_AGO, stored: BEFORE_ANSWER });
    await confirmSeed(w.ctx, ["x@corr.invalid"], { reviewedAt: LONG_AGO });
    const [row] = await w.db.select({ at: accountSettings.seedConfirmedAt }).from(accountSettings)
      .where(eq(accountSettings.accountId, w.accountId));
    expect(row!.at?.toISOString()).toBe(w.ctx.now().toISOString());
  });

  it("the review says when it was read, and an instant that cannot be the review's is not taken", async () => {
    const w = await makeCtx();
    await sent(w, w.mailboxId, A, "x@corr.invalid", { written: LONG_AGO, stored: BEFORE_ANSWER });
    expect((await buildSeedReview(w.ctx)).readAt).toBe(w.ctx.now().toISOString());
    const stamp = async () => (await w.db.select({ at: accountSettings.seedConfirmedAt }).from(accountSettings)
      .where(eq(accountSettings.accountId, w.accountId)))[0]!.at!.toISOString();
    // Later than now: the clock of the press stands.
    await confirmSeed(w.ctx, [], { reviewedAt: new Date("2027-01-01T00:00:00Z") });
    expect(await stamp()).toBe(w.ctx.now().toISOString());
    // Older than the answer already stored: an answer never moves back.
    await confirmSeed(w.ctx, [], { reviewedAt: new Date("2026-07-27T12:00:00Z") });
    expect(await stamp()).toBe(w.ctx.now().toISOString());
  });
});
