import { describe, it, expect, vi } from "vitest";
import { makeTestDb } from "@trafficflow/db/testing";
import { accounts, mailboxes, messages, threads } from "@trafficflow/db";
import { materializeThread, materializeThreads } from "../src/dto/materialize.js";

/**
 * A letter whose date was never learned must not drag its conversation's folder to the store that
 * sorts nulls first: dated letters lead, the undated one trails, and both readers agree.
 *
 * The mail schema swaps to the device twin so the readers speak the store the stub env selects —
 * the same substitution the second config project makes, one test file over.
 */
vi.mock("@trafficflow/db/mail", () => import("@trafficflow/db/mail-sqlite"));

const ID_BASE = "00000000-0000-4000-8000-0000000000";

type Db = Awaited<ReturnType<typeof makeTestDb>>;

async function seed(db: Db) {
  const [acc] = await db.insert(accounts).values({ name: "thread-chronicle" }).returning();
  const accountId = acc!.id;
  const [mb] = await db.insert(mailboxes)
    .values({ accountId, provider: "imap", address: "chronicle@example.test" }).returning();
  return { accountId, mailboxId: mb!.id };
}

type Seed = Awaited<ReturnType<typeof seed>>;

function letter(s: Seed, threadId: string, n: number, date: Date | null, folder: string, unread: boolean) {
  const key = `mid:<chronicle-${n}>`;
  return {
    id: `${ID_BASE}${n}`, accountId: s.accountId, mailboxId: s.mailboxId, threadId,
    messageIdHeader: key, bodyHash: `hash-${n}`, dedupKey: key,
    subject: "the plan", fromAddress: "sender@example.test",
    unread, date, nativeLocator: { folder, ref: `7:${n}` },
  };
}

describe("an undated letter stays at the end of its conversation", () => {
  it("both readers answer dated letters first, then the undated one, in both folders agree", async () => {
    vi.stubEnv("OHMAIL_TEST_DIALECT", "sqlite");
    try {
      const db = await makeTestDb();
      const s = await seed(db);

      // Thread one: an undated letter filed to Archive, then two dated letters in INBOX.
      const [t1] = await db.insert(threads).values({ accountId: s.accountId }).returning();
      await db.insert(messages).values([
        letter(s, t1!.id, 1, null, "Archive", true),
        letter(s, t1!.id, 3, new Date(1000), "INBOX", false),
        letter(s, t1!.id, 2, new Date(1000), "INBOX", false),
      ]);

      // Thread two: no undated letter, but filed folders disagree with date order.
      const [t2] = await db.insert(threads).values({ accountId: s.accountId }).returning();
      await db.insert(messages).values([
        letter(s, t2!.id, 5, new Date(2000), "Archive", false),
        letter(s, t2!.id, 4, new Date(3000), "INBOX", true),
      ]);

      const single1 = await materializeThread(db as never, s.accountId, t1!.id);
      expect(single1, "dated letters lead, the undated one trails").toMatchObject({
        messageIds: [`${ID_BASE}2`, `${ID_BASE}3`, `${ID_BASE}1`],
        folder: "INBOX", unreadCount: 1,
      });

      const single2 = await materializeThread(db as never, s.accountId, t2!.id);
      expect(single2, "chronological ids, folder from the first letter").toMatchObject({
        messageIds: [`${ID_BASE}5`, `${ID_BASE}4`],
        folder: "Archive",
      });

      const map = await materializeThreads(db as never, s.accountId, [t1!.id, t2!.id]);
      expect(map.get(t1!.id)).toEqual(single1);
      expect(map.get(t2!.id)).toEqual(single2);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
