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

it("a new mailbox sends under the name given at sign-up only where its address speaks for that person", async () => {
  const first = async (address: string) => (await (await account("Anna Lea Berger")).connect(address)).displayName;
  for (const address of ["anna@home.example", "berger.a@work.example", "aberger7@work.example", atPrivateProvider("nightowl")])
    expect(await first(address), address).toBe("Anna Lea Berger");
  for (const address of ["hello@studio.example", "praxis@home.example", "no-reply@home.example", "releases@home.example", "ab@home.example", atPrivateProvider("info")])
    expect(await first(address), address).toBeNull();
  const { connect } = await account("Anna Berger");
  expect((await connect("anna@home.example")).displayName).toBe("Anna Berger");
  expect((await connect(atPrivateProvider("nightowl"))).displayName, "a further address that does not say it").toBeNull();
  expect((await connect("me@club.example", "Coach Anna")).displayName, "a typed name").toBe("Coach Anna");
});

it("a name emptied on purpose stays empty, on the row and when the address is connected again", async () => {
  const { db, ctx, connect } = await account("Anna Berger");
  const mailbox = await connect("anna@home.example");
  await svc.update(ctx, mailbox.id, { displayName: "" });
  expect((await svc.get(ctx, mailbox.id)).displayName).toBeNull();
  await db.update(mailboxes).set({ status: "disabled" }).where(eq(mailboxes.id, mailbox.id));
  expect((await connect("anna@home.example")).displayName).toBeNull();
});
