import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";
import { normalizeMessageId } from "@trafficflow/core";
import { drafts, eraseOwedMailbox, mailboxes, messages, outboundSends, recordChange } from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { dbFor, DraftsService, MessageService, SendService, SyncService } from "../src/index.js";
import { seedMessage } from "./helpers.js";

const PG_UP = await realPgAvailable();
const owned = makeOwnedDb(PG_TEST_URL);
afterAll(() => owned.close());

async function blindAudienceFixture() {
  const { db } = owned;
  const accountId = randomUUID();
  const address = (name: string) => name + String.fromCharCode(64) + "review.invalid";
  const [box] = await db.insert(mailboxes).values({
    accountId, provider: "imap", address: address("sender"), sentFolder: "Envoyés",
  }).returning();
  const bcc = [{ name: "Blind recipient", address: address("blind") }];
  const [draft] = await db.insert(drafts).values({
    accountId, mailboxId: box!.id, subject: "Meeting schedule", body: "Meeting schedule.",
    to: [{ name: "Direct recipient", address: address("direct") }], bcc,
  }).returning();
  const ctx = { db: dbFor(db, accountId), accountId, userId: null, now: () => new Date(), requestId: "sent-copy" };
  const sync = new SyncService();
  const service = new MessageService();
  async function mirror(mintedMessageId: string) {
    const id = await seedMessage(db as never, accountId, box!.id, { folder: "Envoyés", from: box!.address });
    await db.transaction(async (tx) => {
      await tx.update(messages).set({ messageIdHeader: normalizeMessageId(mintedMessageId) })
        .where(eq(messages.id, id));
      await recordChange(tx, { accountId, entityType: "message", entityId: id, op: "create", meta: null });
    });
    const initial = await sync.getChanges(ctx);
    const arrival = initial.changes.creates.find((change) => change.id === id);
    expect(arrival).toBeDefined();
    expect(arrival?.entity).not.toHaveProperty("sentBcc");
    return { id, cursor: initial.cursor };
  }
  return { db, ctx, sync, service, mirror, draftId: draft!.id, mailboxId: box!.id, bcc };
}

async function sendWithMirroredCopy() {
  const fixture = await blindAudienceFixture();
  const { ctx, service, mirror, draftId, bcc } = fixture;
  let id = "";
  let cursor = "";
  const sent = await new SendService().send(ctx, draftId, randomUUID(), {
    openSendAdapter: async () => ({
      send: async (outbound) => {
        // Stand in for another synchronizer seeing the provider-filed copy before SMTP finalizes.
        ({ id, cursor } = await mirror(outbound.messageId!));
        return { providerMessageId: outbound.messageId! };
      },
      messageInSent: async () => false,
      close: async () => {},
    }),
  });
  expect(sent.status).toBe("sent");
  expect((await service.get(ctx, id)).sentBcc).toEqual(bcc);
  return { ...fixture, cursor, id };
}

it.skipIf(!PG_UP)("publishes Bcc to a reader that mirrored the provider Sent copy before send settlement", async () => {
  const { ctx, sync, id, cursor, bcc } = await sendWithMirroredCopy();
  const patch = (await sync.getChanges(ctx, { since: cursor })).changes;
  const published = [...patch.creates, ...patch.updates, ...patch.moves].find((change) => change.id === id);
  expect(published?.entity).toMatchObject({ sentBcc: bcc });
});

it.skipIf(!PG_UP)("retains the Sent copy blind audience after the supported finished-draft removal", async () => {
  const { ctx, service, id, draftId, bcc } = await sendWithMirroredCopy();
  await new DraftsService().remove(ctx, draftId);
  expect((await service.get(ctx, id)).sentBcc).toEqual(bcc);
});

it.skipIf(!PG_UP)("publishes the blind audience when an unverified send is recovered from the mirror", async () => {
  const { db, ctx, sync, mailboxId, draftId, bcc, mirror } = await blindAudienceFixture();
  const mintedMessageId = "<" + randomUUID() + String.fromCharCode(64) + "review.invalid>";
  await db.update(drafts).set({ status: "unverified" }).where(eq(drafts.id, draftId));
  const [held] = await db.insert(outboundSends).values({
    accountId: ctx.accountId, draftId, idempotencyKey: randomUUID(), mintedMessageId, status: "unverified",
  }).returning();
  const { id, cursor } = await mirror(mintedMessageId);
  expect(await new SendService().recheckUnverified(ctx, held!, mailboxId, null))
    .toMatchObject({ status: "sent", by: "mirror" });
  const { changes } = await sync.getChanges(ctx, { since: cursor });
  expect(changes.updates.find((change) => change.id === id)?.entity).toMatchObject({ sentBcc: bcc });
});

it.skipIf(!PG_UP)("preserves legacy completed sends on draft removal and clears the blind audience on mailbox erasure", async () => {
  const { db, ctx, draftId, mailboxId, service, id, bcc } = await sendWithMirroredCopy();
  const completed = and(eq(outboundSends.accountId, ctx.accountId), eq(outboundSends.draftId, draftId));
  const [row] = await db.update(outboundSends).set({ sentBcc: null }).where(completed)
    .returning({ id: outboundSends.id });
  await new DraftsService().remove(ctx, draftId);
  expect((await service.get(ctx, id)).sentBcc).toEqual(bcc);

  await db.update(mailboxes).set({ erasedAt: ctx.now() }).where(eq(mailboxes.id, mailboxId));
  const erased = await eraseOwedMailbox(db as never, dialect(db as never), {
    accountId: ctx.accountId, mailboxId, now: ctx.now, maxSteps: 20,
  });
  expect(erased.done).toBe(true);
  const [send] = await db.select({ sentBcc: outboundSends.sentBcc }).from(outboundSends)
    .where(eq(outboundSends.id, row!.id));
  expect(send?.sentBcc).toBeNull();
});
