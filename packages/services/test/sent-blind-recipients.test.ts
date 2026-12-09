import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { normalizeMessageId } from "@trafficflow/core";
import { drafts, mailboxes, messages } from "@trafficflow/db";
import { SendService } from "../src/index.js";
import { materializeMessages } from "../src/dto/materialize.js";
import { makeCtx, otherAccount, seedMessage } from "./helpers.js";

it("projects a completed send's blind audience only onto the sender's Sent copy", async () => {
  const { db, accountId, mailboxId, ctx } = await makeCtx(new Date(Date.UTC(2026, 6, 28)));
  const to = [{ name: "Ari", address: "ari@sample.invalid" }];
  const cc = [{ name: "Robin", address: "robin@sample.invalid" }];
  const bcc = [{ name: "Sage", address: "sage@sample.invalid" }];
  const [box] = await db.update(mailboxes).set({ sentFolder: "Envoyés" })
    .where(eq(mailboxes.id, mailboxId)).returning();
  const [draft] = await db.insert(drafts).values({
    accountId,
    mailboxId,
    subject: "Fwd: Plans",
    body: "The updated schedule.",
    to,
    cc,
    bcc,
  }).returning();
  const result = await new SendService().send(ctx, draft!.id, "plans", {
    openSendAdapter: async () => ({
      send: async (message) => {
        expect(message.to).toEqual(to);
        expect(message.cc).toEqual(cc);
        expect(message.bcc).toEqual(bcc);
        return { providerMessageId: message.messageId! };
      },
      messageInSent: async () => false,
      close: async () => {},
    }),
  });
  expect(result.status).toBe("sent");
  const { accountId: otherId, mailboxId: otherBox } = await otherAccount(db, box!.address);
  const seedCopy = async (account: string, mailbox: string, folder: string, desired = folder) => {
    const id = await seedMessage(db, account, mailbox, { folder, desired, from: box!.address });
    await db.update(messages).set({
      messageIdHeader: normalizeMessageId(result.providerMessageId),
      toAddresses: to,
      ccAddresses: cc,
    }).where(eq(messages.id, id));
    return id;
  };
  const sent = await seedCopy(accountId, mailboxId, "Envoyés");
  const inboxTwin = await seedCopy(accountId, mailboxId, "INBOX", "Envoyés");
  const toCopy = await seedCopy(otherId, otherBox, "INBOX");
  const ccCopy = await seedCopy(otherId, otherBox, "Sent");

  const ours = await materializeMessages(ctx.db, accountId, [inboxTwin, sent]);
  expect(ours.get(inboxTwin)).not.toHaveProperty("sentBcc");
  expect(ours.get(sent)).toMatchObject({ to, cc, sentBcc: bcc });
  const theirs = await materializeMessages(db, otherId, [toCopy, ccCopy]);
  expect(theirs.get(toCopy)).not.toHaveProperty("sentBcc");
  expect(theirs.get(ccCopy)).not.toHaveProperty("sentBcc");
});
