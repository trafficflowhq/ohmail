import { randomUUID } from "node:crypto";
import { accounts, mailboxes, messageBodies, messages, type Tx } from "@trafficflow/db";
import { makeTestDb } from "@trafficflow/db/testing";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import {
  arrivedDamaged,
  DAMAGED,
  normalizeMime,
  refillStorageCapBody,
  unhuskJunkFiledBody,
} from "@trafficflow/core/mail";

/**
 * WHETHER A LETTER ARRIVED DAMAGED IS A FACT OF THE BYTES ITS TEXT WAS READ FROM. A letter emptied by a verdict or
 * by the account's storage gets its text back from the mail server's copy, and that copy can be another one than the
 * first: a whole one after a broken one, or the reverse. The mark goes with the text, and every other stored line stays.
 */
const lines = (...l: string[]): Buffer => Buffer.from(l.join("\r\n"));
const HEAD = [
  "Message-ID: <pears@x.example>",
  "From: a@x.example",
  "To: b@x.example",
  "Subject: Pears",
  "MIME-Version: 1.0",
];
const WHOLE = lines(...HEAD, "Content-Type: text/plain", "", "Pears", "");
// Its header names no delimiter, so nothing says where the one part begins.
const BROKEN = lines(
  ...HEAD,
  "Content-Type: multipart/mixed",
  "",
  "--leaf",
  "Content-Type: text/plain",
  "",
  "Pears",
  "--leaf--",
  "",
);
const STORED = { subject: ["Pears"], "x-kept": ["stays"] };

describe("the mark of a damaged letter follows its text", () => {
  let db: Tx;
  beforeAll(async () => {
    db = (await makeTestDb()) as unknown as Tx;
  }, 120_000);

  async function emptied(withheldReason: "junk_filed" | "storage_cap", marked: boolean) {
    const accountId = randomUUID();
    await db.insert(accounts).values({ id: accountId, name: "pears" });
    const [mb] = await db
      .insert(mailboxes)
      .values({ accountId, provider: "imap", address: `me-${accountId}@own.invalid` })
      .returning();
    const dedupKey = `pears:${randomUUID()}`;
    const [m] = await db
      .insert(messages)
      .values({
        accountId,
        mailboxId: mb!.id,
        bodyHash: "h",
        dedupKey,
        subject: "Pears",
        fromAddress: "a@x.example",
        messageIdHeader: "pears@x.example",
        nativeLocator: { folder: "INBOX", ref: "1:1" },
      })
      .returning();
    await db.insert(messageBodies).values({
      messageId: m!.id,
      accountId,
      text: "",
      withheldReason,
      headers: marked ? { ...STORED, [DAMAGED]: ["1"] } : STORED,
    });
    return {
      accountId,
      mailboxId: mb!.id,
      husk: { id: m!.id, dedupKey, messageIdHeader: "pears@x.example" },
    };
  }
  const stored = async (id: string) =>
    (await db.select().from(messageBodies).where(eq(messageBodies.messageId, id)))[0]!;

  const ways = {
    "out of Junk": async (raw: Buffer, marked: boolean) => {
      const w = await emptied("junk_filed", marked);
      expect(await unhuskJunkFiledBody(db, { ...w, fresh: await normalizeMime(raw), capBytes: null })).toBe(
        "restored",
      );
      return w.husk.id;
    },
    "when the storage has room again": async (raw: Buffer, marked: boolean) => {
      const w = await emptied("storage_cap", marked);
      const done = await refillStorageCapBody(db, {
        ...w,
        fresh: await normalizeMime(raw),
        capBytes: 1_000_000,
      });
      expect(done.outcome).toBe("refilled");
      return w.husk.id;
    },
    "from an arrival's bytes": async (raw: Buffer, marked: boolean) => {
      const w = await emptied("junk_filed", marked);
      const fresh = await normalizeMime(raw);
      const body = { text: fresh.textBody, html: fresh.htmlBody, headers: fresh.headers };
      const repo = makeDrizzleRepo(db as never);
      expect(
        await repo.restoreWithheldBody!(w.husk.id, body, { accountId: w.accountId, capBytes: null }),
      ).toBe(true);
      return w.husk.id;
    },
  };

  it("reads the two copies as whole and as damaged", async () => {
    expect(arrivedDamaged((await normalizeMime(WHOLE)).headers)).toBe(false);
    expect(arrivedDamaged((await normalizeMime(BROKEN)).headers)).toBe(true);
  });

  for (const [way, restore] of Object.entries(ways)) {
    it(`${way}: a broken copy brings the mark, a whole one takes it away, and the other lines stay`, async () => {
      const brought = await stored(await restore(BROKEN, false));
      expect(brought.text.trim()).toBe("Pears");
      expect(brought.headers).toEqual({ ...STORED, [DAMAGED]: ["1"] });
      const taken = await stored(await restore(WHOLE, true));
      expect(taken.text.trim()).toBe("Pears");
      expect(taken.headers).toEqual(STORED);
    });
  }
});
