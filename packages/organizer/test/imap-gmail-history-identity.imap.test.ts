import { createHash, randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { ImapFlow } from "imapflow";
import { describe, expect, it } from "vitest";
import { ImapAdapter, IMPORT_BANDWIDTH_BUDGET_BYTES } from "@trafficflow/core/adapters/imap";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { UNMETERED_STORAGE_CAP } from "@trafficflow/core/mail";
import {
  accounts,
  attachments,
  bindDb,
  mailboxes,
  messageInstances,
  messages,
  threads,
  type Tx,
} from "@trafficflow/db";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { rigAppendDate } from "../../../test/support/rig-append-date.js";
import { KnownSetCache } from "../src/known-set.js";
import { runSyncCycle } from "../src/sync.js";
import { dbUrlFor } from "./_workerdb.js";

function letter(fill: string, unnamed: boolean, bytes = 300 * 1024) {
  return Buffer.from(
    [
      "Message-ID: <same-message-id>",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="review"',
      "",
      "--review",
      "Content-Type: text/plain",
      "",
      "Expected body.",
      ...(unnamed
        ? [
            "--review",
            "Content-Type: application/octet-stream",
            "Content-Transfer-Encoding: base64",
            "",
            "bWlzc2luZy1maWxl",
          ]
        : []),
      "--review",
      "Content-Type: application/octet-stream",
      'Content-Disposition: attachment; filename="fixture.bin"',
      "Content-Transfer-Encoding: base64",
      "",
      ...Buffer.from(fill.repeat(bytes))
        .toString("base64")
        .match(/.{1,76}/g)!,
      "--review--",
      "",
    ].join("\r\n"),
  );
}

async function imported(
  letters: Buffer[],
  legacy?: {
    gmail: boolean;
    copy: Buffer;
    reset?: true;
    retry?: true;
    seedWhole?: true;
    sourceChange?: "move" | "rename" | "remove-label" | "reset";
    recordedDigest?: true;
    spentAllowance?: true;
    differentArrival?: true;
  },
) {
  const db = makeOwnedDb(dbUrlFor(import.meta.url));
  const address = randomUUID() + String.fromCharCode(64) + "fixture.invalid";
  const auth = { user: address, pass: "fixture" };
  const openWire = () =>
    new ImapFlow({
      host: "127.0.0.1",
      port: Number(process.env.IMAP_PORT ?? 3143),
      secure: false,
      auth,
      logger: false,
      disableAutoIdle: true,
      doSTARTTLS: false,
    });
  const wire = openWire();
  const accountId = randomUUID();
  const tx = db.db as unknown as Tx;
  const adapter = new ImapAdapter(
    { host: legacy?.gmail === false ? "127.0.0.1" : "imap.gmail.com", port: 993, secure: false, auth },
    { client: wire, capabilityOverrides: { condstore: true } },
  );
  try {
    await wire.connect();
    const fixtureTime = Date.UTC(2026, 11, 1, 10, 1);
    const arrived = rigAppendDate(60_000, fixtureTime);
    const sourceFolder =
      legacy?.sourceChange === "rename" || legacy?.sourceChange === "remove-label" ? "Original" : "INBOX";
    if (sourceFolder !== "INBOX") await wire.mailboxCreate(sourceFolder);
    for (const raw of letters) await wire.append(sourceFolder, raw, [], arrived);
    wire.capabilities.set("CONDSTORE", true);
    await tx.insert(accounts).values({ id: accountId, name: "Provider review fixture" });
    const [mailbox] = await tx
      .insert(mailboxes)
      .values({
        accountId,
        address,
        provider: "imap",
        status: "connected",
      })
      .returning();
    const mailboxId = mailbox!.id;
    const repo = makeDrizzleRepo(bindDb(tx, { account: accountId }) as unknown as Tx);
    const sync = async (active: ImapAdapter, knownSet: KnownSetCache): Promise<void> => {
      await runSyncCycle({
        repo,
        adapter: active,
        accountId,
        mailboxId,
        role: "reader",
        writeAuthority: { noLease: "reader" },
        storageCap: UNMETERED_STORAGE_CAP,
        batchMessages: 200,
        startHistorySweep: false,
        knownSet,
        ingestRuns: { maxMembers: 100, maxBodyBytes: 8 * 1024 * 1024, maxAgeMs: 10_000 },
      });
    };
    const knownSet = new KnownSetCache(mailboxId);
    knownSet.paged = true;
    const live = and(eq(messages.mailboxId, mailboxId), isNull(messages.deletedAt));
    let seededId: string | undefined;
    if (legacy) {
      const oldWire = openWire();
      const oldAdapter = new ImapAdapter(
        { host: legacy.seedWhole ? "imap.gmail.com" : "127.0.0.1", port: 993, secure: false, auth },
        { client: oldWire },
      );
      await oldWire.connect();
      try {
        await oldAdapter.connect();
        await sync(oldAdapter, new KnownSetCache(mailboxId));
        // GreenMail still tracks a selection after logout. Release the label before deleting it.
        if (legacy.sourceChange === "remove-label") await oldWire.mailboxOpen("INBOX");
      } finally {
        await oldAdapter.close();
        oldWire.close();
      }
      const seeded = await tx
        .select({ id: messages.id, key: messages.dedupKey, locator: messages.nativeLocator })
        .from(messages)
        .where(live);
      seededId = seeded[0]?.id;
      expect(seeded.map(({ key }) => key.split(":")[0])).toEqual([legacy.seedWhole ? "fp1" : "fp2"]);
      if (legacy.recordedDigest) {
        const contentSha256 = createHash("sha256")
          .update(Buffer.alloc(2 * 1024 * 1024, "x"))
          .digest("hex");
        await tx
          .update(attachments)
          .set({ contentSha256, sizeBytes: 2 * 1024 * 1024 })
          .where(eq(attachments.messageId, seeded[0]!.id));
      }
      if (legacy.differentArrival) {
        await tx
          .update(messages)
          .set({ arrivedAt: new Date(arrived.getTime() - 60_000) })
          .where(eq(messages.id, seeded[0]!.id));
      }
      if (legacy.sourceChange === "reset") {
        const before = (await repo.getMailboxFolders(mailboxId)).find(
          ({ folder }) => folder === sourceFolder,
        )!;
        const previousEpoch = (BigInt(before.uidValidity) + 1n).toString();
        const locator = seeded[0]!.locator as { folder: string; ref: string; rfc822Size: number };
        await tx
          .update(messages)
          .set({ nativeLocator: { ...locator, ref: previousEpoch + ":1" } })
          .where(eq(messages.id, seeded[0]!.id));
        await tx
          .update(messageInstances)
          .set({ uidvalidity: BigInt(previousEpoch) })
          .where(eq(messageInstances.messageId, seeded[0]!.id));
        await repo.upsertMailboxFolder(mailboxId, sourceFolder, { ...before, uidValidity: previousEpoch });
      } else if (legacy.sourceChange === "rename") {
        await wire.mailboxRename(sourceFolder, "Label");
      } else {
        await wire.mailboxCreate("Label");
        if (legacy.spentAllowance) {
          const { uidValidity } = await wire.mailboxOpen("Label");
          await repo.upsertMailboxFolder(mailboxId, "Label", {
            uidValidity: String(uidValidity),
            uidNext: 1,
            highestModseq: "0",
            scanNextUid: 0,
          });
          const historyStore = repo.imapHistoryStore(accountId, mailboxId);
          await historyStore.update(() => ({
            cooldownUntil: 0,
            rate: 1,
            buckets: [[Date.now() + 60_000, IMPORT_BANDWIDTH_BUDGET_BYTES]],
          }));
        }
        const copyArrival = legacy.differentArrival ? rigAppendDate(0, fixtureTime) : arrived;
        await wire.append("Label", legacy.copy, [], copyArrival);
        if (legacy.sourceChange === "remove-label") await wire.mailboxDelete(sourceFolder);
        if (legacy.sourceChange === "move") {
          await wire.mailboxOpen(sourceFolder);
          await wire.messageDelete("1", { uid: true });
        }
      }
      if (legacy.spentAllowance) {
        const retry = Buffer.from("Message-ID: <separate-retry>\r\nSubject: Retry\r\n\r\nBody.\r\n");
        await wire.append("Label", retry, [], arrived);
      }
      if (legacy.retry || legacy.spentAllowance) {
        const selected = await wire.mailboxOpen("Label");
        await repo.recordMessageFailure(mailboxId, {
          accountId,
          folder: "Label",
          uidValidity: selected.uidValidity.toString(),
          uid: selected.uidNext - 1,
          code: "unclassified",
          version: "previous",
          nextAttemptAt: new Date(0),
        });
      }
    }
    await adapter.connect();
    await sync(adapter, knownSet);
    if (legacy?.reset) {
      const before = await repo.getMailboxFolders(mailboxId);
      const label = before.find(({ folder }) => folder === "Label")!;
      await repo.upsertMailboxFolder(mailboxId, "Label", {
        uidValidity: (BigInt(label.uidValidity) + 1n).toString(),
        uidNext: label.uidNext,
        highestModseq: label.highestModseq,
        scanNextUid: 1,
      });
      knownSet.drop("fixture reset");
      await sync(adapter, knownSet);
    }
    const saved = await tx.select({ id: messages.id, key: messages.dedupKey }).from(messages).where(live);
    const files = await tx
      .select({
        partId: attachments.partId,
        filename: attachments.filename,
        contentType: attachments.contentType,
        sizeBytes: attachments.sizeBytes,
      })
      .from(attachments)
      .innerJoin(messages, eq(messages.id, attachments.messageId))
      .where(live);
    const instances = await tx
      .select({ folder: messageInstances.folder })
      .from(messageInstances)
      .where(eq(messageInstances.mailboxId, mailboxId));
    const conversations = await tx
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.accountId, accountId));
    return {
      count: saved.length,
      ids: saved.map(({ id }) => id),
      seededId,
      files,
      keys: saved.map(({ key }) => key.split(":")[0]),
      threads: conversations.length,
      instances,
    };
  } finally {
    await adapter.close();
    wire.close();
    await db.close();
  }
}

describe("Gmail history attachment identity", () => {
  it("stores both UIDs sharing headers, text, MIME structure and attachment length", async () => {
    const first = letter("x", false);
    const second = letter("y", false);
    expect(first.length).toBe(second.length);
    const saved = await imported([first, second]);
    expect(saved.count).toBe(2);
    expect(saved.files).toHaveLength(2);
  });

  it("stores binary attachment metadata even without a filename or disposition", async () => {
    const saved = await imported([letter("x", true)]);
    expect(saved.count).toBe(1);
    expect(saved.files.sort((a, b) => (a.partId ?? "").localeCompare(b.partId ?? ""))).toEqual([
      { partId: "2", filename: null, contentType: "application/octet-stream", sizeBytes: 12 },
      {
        partId: "3",
        filename: "fixture.bin",
        contentType: "application/octet-stream",
        sizeBytes: 300 * 1024,
      },
    ]);
  });
});

describe("complete IMAP reads of legacy slim letters", () => {
  it("joins a Gmail label copy to the original slim row and upgrades its identity without a second thread", async () => {
    const source = letter("x", false, 2 * 1024 * 1024);
    const saved = await imported([source], { gmail: true, copy: source, reset: true });
    expect(saved.count).toBe(1);
    expect(saved.threads).toBe(1);
    expect(saved.keys).toEqual(["fp1"]);
    expect(saved.instances.map(({ folder }) => folder).sort()).toEqual(["INBOX", "Label"]);
  });

  it("heals a retried Gmail copy into the same legacy row and thread", async () => {
    const source = letter("x", false, 2 * 1024 * 1024);
    const saved = await imported([source], { gmail: true, copy: source, retry: true });
    expect(saved.count).toBe(1);
    expect(saved.threads).toBe(1);
    expect(saved.keys).toEqual(["fp1"]);
    expect(saved.instances.map(({ folder }) => folder).sort()).toEqual(["INBOX", "Label"]);
  });

  it("reuses a whole row when the arriving copy is read slim", async () => {
    const source = letter("x", false, 2 * 1024 * 1024);
    const saved = await imported([source], {
      gmail: false,
      copy: source,
      seedWhole: true,
      sourceChange: "move",
    });
    expect(saved.ids).toEqual([saved.seededId]);
    expect(saved.threads).toBe(1);
    expect(saved.keys).toEqual(["fp1"]);
  });

  it.each(["move", "rename", "remove-label", "reset"] as const)(
    "reuses the slim row after %s when its attachment digest verifies the full source",
    async (sourceChange) => {
      const source = letter("x", false, 2 * 1024 * 1024);
      const saved = await imported([source], {
        gmail: true,
        copy: source,
        sourceChange,
        recordedDigest: true,
      });
      expect(saved.ids).toEqual([saved.seededId]);
      expect(saved.threads).toBe(1);
      expect(saved.keys).toEqual(["fp1"]);
    },
  );

  it("still processes retries after a Gmail identity read exhausts its allowance", async () => {
    const source = letter("x", false, 2 * 1024 * 1024);
    const different = letter("y", false, 2 * 1024 * 1024);
    const saved = await imported([source], { gmail: true, copy: different, spentAllowance: true });
    expect(saved.count).toBe(3);
    expect(saved.instances.filter(({ folder }) => folder === "Label")).toHaveLength(2);
  });

  it("uses the attachment digest after a move changes the server arrival time", async () => {
    const source = letter("x", false, 2 * 1024 * 1024);
    const saved = await imported([source], {
      gmail: true,
      copy: source,
      sourceChange: "move",
      recordedDigest: true,
      differentArrival: true,
    });
    expect(saved.ids).toEqual([saved.seededId]);
    expect(saved.threads).toBe(1);
  });

  it("recognizes a slim text letter after reset when its fingerprint covered every part", async () => {
    const body = ("text".repeat(32) + "\r\n").repeat(9_000);
    const source = Buffer.from("Message-ID: <text-fixture>\r\nContent-Type: text/plain\r\n\r\n" + body);
    const saved = await imported([source], { gmail: true, copy: source, sourceChange: "reset" });
    expect(saved.ids).toEqual([saved.seededId]);
    expect(saved.keys).toEqual(["fp1"]);
  });

  it("keeps both rows after reset when the slim import never read the attachment", async () => {
    const source = letter("x", false, 2 * 1024 * 1024);
    const saved = await imported([source], { gmail: true, copy: source, sourceChange: "reset" });
    expect(saved.ids).toHaveLength(2);
    expect(saved.ids).toContain(saved.seededId);
    expect(saved.keys.sort()).toEqual(["fp1", "fp2"]);
    expect(saved.files).toHaveLength(2);
  });

  it("imports the new label when a removed label cannot supply identity evidence", async () => {
    const original = letter("x", false, 2 * 1024 * 1024);
    const different = letter("y", false, 2 * 1024 * 1024);
    const saved = await imported([original], { gmail: true, copy: different, sourceChange: "remove-label" });
    expect(saved.ids.some((id) => id !== saved.seededId)).toBe(true);
    expect(saved.instances.some(({ folder }) => folder === "Label")).toBe(true);
  });

  it("keeps the different attachment after a move when the recorded file digest disagrees", async () => {
    const source = letter("x", false, 2 * 1024 * 1024);
    const different = letter("y", false, 2 * 1024 * 1024);
    const saved = await imported([source], {
      gmail: true,
      copy: different,
      sourceChange: "move",
      recordedDigest: true,
    });
    expect(saved.keys).toContain("fp1");
    expect(saved.ids.some((id) => id !== saved.seededId)).toBe(true);
  });

  it("separates a generic IMAP copy with different bytes in an equal-length file", async () => {
    const source = letter("x", false, 2 * 1024 * 1024);
    const different = letter("y", false, 2 * 1024 * 1024);
    expect(source.length).toBe(different.length);
    const saved = await imported([source], { gmail: false, copy: different });
    expect(saved.count).toBe(2);
  });

  it("does not join a Gmail label copy to a slim row with a different file", async () => {
    const source = letter("x", false, 2 * 1024 * 1024);
    const different = letter("y", false, 2 * 1024 * 1024);
    expect(source.length).toBe(different.length);
    const saved = await imported([source], { gmail: true, copy: different });
    expect(saved.count).toBe(2);
  });
});

it("serializes durable byte reservations and reads the cooldown from a new Postgres connection", async () => {
  const url = dbUrlFor(import.meta.url);
  const first = makeOwnedDb(url);
  const second = makeOwnedDb(url);
  const accountId = randomUUID();
  const tx = first.db as unknown as Tx;
  const now = Date.now();
  const expiry = now + 60_000;
  const limit = 2 * 1024 * 1024 * 1024;
  try {
    await tx.insert(accounts).values({ id: accountId, name: "History admission fixture" });
    const [mailbox] = await tx
      .insert(mailboxes)
      .values({
        accountId,
        address: randomUUID() + String.fromCharCode(64) + "fixture.invalid",
        provider: "imap",
        status: "connected",
      })
      .returning();
    const store = (db: typeof first) =>
      makeDrizzleRepo(
        bindDb(db.db as unknown as Tx, { account: accountId }) as unknown as Tx,
      ).imapHistoryStore(accountId, mailbox!.id);

    const wait = now + 16 * 60 * 60 * 1000;
    await store(first).update(() => ({ cooldownUntil: wait, rate: 0.5, buckets: [[expiry, limit - 100]] }));
    const reserved: number[] = [];
    await Promise.all(
      [first, second].map((db) =>
        store(db).update((previous) => {
          const state = previous!;
          const spent = state.buckets[0]![1];
          const granted = Math.min(75, limit - spent);
          reserved.push(granted);
          return { ...state, buckets: [[expiry, spent + granted]] };
        }),
      ),
    );
    expect(reserved.sort((a, b) => a - b)).toEqual([25, 75]);
    expect(await store(second).read()).toEqual({
      cooldownUntil: wait,
      rate: 0.5,
      buckets: [[expiry, limit]],
    });
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});
