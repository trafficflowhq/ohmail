import { expect, it } from "vitest";
import { makeTestDb } from "@trafficflow/db/testing";
import { accounts, mailboxes, UNMETERED_ACCESS, users } from "@trafficflow/db";
import { StaticKeyProvider } from "@trafficflow/core";
import { SHARED_PROVIDER_DOMAINS } from "@trafficflow/core/rule-order";
import { eq } from "drizzle-orm";
import { dbFor, makeMailboxService, type ServiceContext } from "../src/index.js";
import { fixturePassword } from "../../../test/support/fixture-credentials.js";

const svc = makeMailboxService({
  keyProvider: StaticKeyProvider.fromSecret(Buffer.alloc(32, 7), 1), accessOf: async () => UNMETERED_ACCESS,
});
const imap = { host: "imap.example", port: 993, secure: true, user: "u", pass: fixturePassword("sign-up-name") };

/** An address at a provider private people use; the domain comes from the product's own list. */
const atPrivateProvider = (local: string) => `${local}@${[...SHARED_PROVIDER_DOMAINS][0]!}`;

async function account(displayName: string) {
  const db = await makeTestDb();
  const [a] = await db.insert(accounts).values({ name: displayName }).returning();
  const [u] = await db.insert(users).values({ accountId: a!.id, email: `${a!.id}@login.example`, displayName }).returning();
  const ctx: ServiceContext = {
    db: dbFor(db, a!.id), accountId: a!.id, userId: u!.id, now: () => new Date(Date.UTC(2026, 7, 1, 12)), requestId: "r",
  };
  const connect = (address: string, displayNameTyped?: string) =>
    svc.create(ctx, { provider: "imap", address, imap, displayName: displayNameTyped }, { probe: async () => ({ verdict: "ok" }) });
  return { db, ctx, connect };
}

it("a connection that names nobody stays undecided, however well the address fits: the first letter asks", async () => {
  for (const address of ["anna@home.example", "berger.a@work.example", atPrivateProvider("nightowl"), "praxis@home.example"]) {
    const { ctx, connect } = await account("Anna Lea Berger");
    const made = await connect(address);
    expect([made.displayName, made.senderNameDecidedAt], address).toEqual([null, undefined]);
    expect((await svc.list(ctx))[0]!.senderNameOffer, address).toBe("Anna Lea Berger");
  }
  const { connect } = await account("Anna Berger");
  expect((await connect("me@club.example", "Coach Anna")).displayName, "a typed name").toBe("Coach Anna");
});

it("a provider's sign-in names nobody either, not even at a pseudonym's first mailbox", async () => {
  const { ctx } = await account("Anna Berger");
  const oauth = { provider: "microsoft", tenant: "common", refreshToken: fixturePassword("sign-up-refresh"), accessToken: fixturePassword("sign-up-access"),
    imap: { host: "outlook.office365.example", port: 993, secure: true } };
  const signIn = (address: string) =>
    svc.connectOAuth(ctx, { provider: "outlook", address, oauth }, { probe: async () => ({ verdict: "ok" }) });
  const { mailbox } = await signIn(atPrivateProvider("nightowl"));
  expect([mailbox.displayName, mailbox.senderNameDecidedAt]).toEqual([null, undefined]);
  expect((await svc.list(ctx))[0]!.senderNameOffer).toBe("Anna Berger");
  // Signed in again, the same mailbox keeps what its person decided meanwhile.
  await svc.answerSenderName(ctx, mailbox.id, { use: true });
  expect((await signIn(mailbox.address)).mailbox.displayName).toBe("Anna Berger");
});

it("an address connected again keeps the newest decision by its time, whichever row sorts last", async () => {
  const { db, ctx, connect } = await account("Anna Berger");
  const day = (n: number) => new Date(Date.UTC(2026, 6, n));
  const row = (id: string, displayName: string | null, decided: Date | null, made: Date) => ({
    id: `${id.repeat(8)}-0000-4000-8000-000000000000`, accountId: ctx.accountId, provider: "imap", address: "anna@home.example",
    status: "disabled" as const, displayName, senderNameDecidedAt: decided, createdAt: made,
  });
  // The older decision has the greater id and was even made on the newer row; the newest one took the name off.
  await db.insert(mailboxes).values([row("f", "Anna B.", day(2), day(9)), row("1", null, day(5), day(3)), row("c", "Never asked", null, day(20))]);
  expect(await connect("anna@home.example")).toMatchObject({ displayName: null, senderNameDecidedAt: day(5).toISOString() });
  expect((await svc.list(ctx)).at(-1)!.senderNameOffer).toBeUndefined();
});

it("a name emptied on purpose stays empty, on the row and when the address is connected again", async () => {
  const { db, ctx, connect } = await account("Anna Berger");
  const mailbox = await connect("anna@home.example");
  await svc.update(ctx, mailbox.id, { displayName: "" });
  expect((await svc.get(ctx, mailbox.id)).displayName).toBeNull();
  await db.update(mailboxes).set({ status: "disabled" }).where(eq(mailboxes.id, mailbox.id));
  expect((await connect("anna@home.example")).displayName).toBeNull();
});

it("a mailbox nobody was asked about offers the person's own name once; either answer ends the question", async () => {
  const { ctx, connect } = await account("Anna Berger");
  const praxis = await connect("praxis@home.example");
  const studio = await connect("hello@studio.example");
  const row = async (id: string) => (await svc.list(ctx)).find((m) => m.id === id)!;
  expect([(await row(praxis.id)).senderNameOffer, (await row(studio.id)).senderNameOffer]).toEqual(["Anna Berger", "Anna Berger"]);

  // Yes or no, and never a name the request brings.
  for (const body of [{ use: "Somebody Else" }, { use: "Anna Berger" }, { use: null }, {}]) {
    await expect(svc.answerSenderName(ctx, praxis.id, body)).rejects.toMatchObject({ httpStatus: 400 });
  }
  expect((await row(praxis.id)).displayName).toBeNull();

  expect((await svc.answerSenderName(ctx, praxis.id, { use: true })).displayName).toBe("Anna Berger");
  expect((await svc.answerSenderName(ctx, studio.id, { use: false })).displayName).toBeNull();
  expect([(await row(praxis.id)).senderNameOffer, (await row(studio.id)).senderNameOffer]).toEqual([undefined, undefined]);
  // A second answer, from another tab or a lost reply, changes nothing that was decided.
  expect((await svc.answerSenderName(ctx, studio.id, { use: true })).displayName).toBeNull();
  await svc.update(ctx, praxis.id, { displayName: "Praxis Berger" });
  expect((await svc.answerSenderName(ctx, praxis.id, { use: false })).displayName).toBe("Praxis Berger");
});

it("the form's own answer is a decision, none included, and it outlives a new connection", async () => {
  const { db, ctx } = await account("Anna Berger");
  const connect = (address: string, displayName: string | null) =>
    svc.create(ctx, { provider: "imap", address, imap, displayName }, { probe: async () => ({ verdict: "ok" }) });
  const bare = await connect("anna@home.example", "   ");
  expect(bare.displayName, "emptied in the form, although the address says the name").toBeNull();
  expect((await svc.list(ctx))[0]!.senderNameOffer).toBeUndefined();
  await db.update(mailboxes).set({ status: "disabled" }).where(eq(mailboxes.id, bare.id));
  const again = await svc.create(ctx, { provider: "imap", address: "anna@home.example", imap }, { probe: async () => ({ verdict: "ok" }) });
  expect(again.displayName).toBeNull();
  expect((await svc.list(ctx)).find((m) => m.id === again.id)!.senderNameOffer).toBeUndefined();
  await expect(connect("two@home.example", "Two\nlines")).rejects.toMatchObject({ httpStatus: 400 });
  expect((await connect("me@club.example", " Coach   Anna ")).displayName).toBe("Coach Anna");
});

it("another account's mailbox cannot be answered for", async () => {
  const { connect } = await account("Anna Berger");
  const other = await account("Bea Roth");
  const { id } = await connect("praxis@home.example");
  await expect(svc.answerSenderName(other.ctx, id, { use: false })).rejects.toMatchObject({ httpStatus: 404 });
});
