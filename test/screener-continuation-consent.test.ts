import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { accounts, folderState, mailboxes, messages, threads } from "@trafficflow/db";
import { makeTestDb } from "@trafficflow/db/testing";
import { acceptedConversations, conversationStillAccepts } from "../packages/core/src/correspondent.js";
import { normalizeMime } from "../packages/core/src/mime.js";

it("withdraws only the continuation replying to the sender whose consent was withdrawn", async () => {
  const db = await makeTestDb();
  const accountId = randomUUID();
  const mailboxId = randomUUID();
  const threadId = randomUUID();
  const address = "me@example.invalid";
  const author = "newcomer@example.invalid";
  await db.insert(accounts).values({ id: accountId, name: "Mailbox" });
  await db.insert(mailboxes).values({ id: mailboxId, accountId, provider: "imap", address });
  await db.insert(threads).values({ id: threadId, accountId, subject: "Plans" });

  const parents = ["first", "second"].map(name => ({
    id: randomUUID(), accountId, mailboxId, threadId, subject: "Plans",
    messageIdHeader: `${name}@example.invalid`, fromAddress: `${name}@example.invalid`,
    toAddresses: [{ address }], authVerdict: "pass" as const, bodyHash: name, dedupKey: name,
  }));
  await db.insert(messages).values(parents);
  const decidedAt = new Date();
  function setConsent(messageId: string, at: Date | null) {
    return db.insert(folderState).values({
      id: messageId, accountId, messageId, desiredFolder: "INBOX", observedFolder: "INBOX", decidedAt: at,
      lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
    }).onConflictDoUpdate({ target: folderState.id, set: { decidedAt: at } });
  }
  for (const parent of parents) await setConsent(parent.id, decidedAt);

  const reply = await normalizeMime(`From: ${author}\r\nTo: ${address}\r\nSubject: Re: Plans\r\n\r\nThanks!`);
  const admissions = await acceptedConversations(db, accountId, parents.map(parent => ({
    author, references: [parent.messageIdHeader], reply,
  })));
  for (const withdrawn of parents) {
    await setConsent(withdrawn.id, null);
    for (const [index, parent] of parents.entries()) {
      const evidence = admissions.get(index)!;
      expect(evidence.corroboration).toBe("continuation");
      expect(await conversationStillAccepts(db, accountId, threadId, author, evidence.citedMessageId, true))
        .toBe(parent.id !== withdrawn.id);
    }
    await setConsent(withdrawn.id, decidedAt);
  }
});
