import { MemoryMirrorStore, ohboxView, triagePiles } from "@ohmail/client-engine";
import { runSyncCycle } from "@ohmail/organizer/sync";
import type { EngineMessage } from "@ohmail/wire";
import { UNMETERED_STORAGE_CAP } from "@trafficflow/core/mail";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { ImapAdapter } from "@trafficflow/core/adapters/imap";
import { accounts, contacts, mailboxes, type Tx } from "@trafficflow/db";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { realPgAvailable, serviceUp } from "@trafficflow/db/testing";
import {
  dbFor,
  MessageService,
  SyncService,
  TriageService,
  type Db,
  type ServiceContext,
} from "@trafficflow/services";
import { afterAll, describe, expect, it } from "vitest";
import { FIXTURE_DOOR, FIXTURE_LEASE } from "../../../packages/organizer/test/_door.js";
import { greenmailPorts } from "../../../packages/organizer/test/_greenmail-ports.js";
import {
  DB_URL,
  emlOf,
  imapCfg,
  rawClient,
  uidInFolder,
} from "../../../packages/organizer/test/_workerenv.js";

const greenmail = greenmailPorts();
const pgAvailable = await realPgAvailable();
const greenmailUp = serviceUp("greenmail", `${greenmail.imapHost}:${greenmail.imapPort}`).up;
const owned = pgAvailable && greenmailUp ? makeOwnedDb(DB_URL) : undefined;
afterAll(async () => owned?.close());

const titles = {
  archived: "A letter for Archive",
  filed: "A letter for Projects",
  expunged: "A letter to delete",
  parked: "A letter to answer later",
};
const sharedId = "shared@messages.test";
const expungedId = "expunged@messages.test";

// A mail sender reused a Message-ID. GreenMail keeps the two distinct letters and the client
// mirrors get their placement from the same delta feed used by the paired apps.
describe.skipIf(!owned)("Ohbox after another mail app files letters", () => {
  it.each(["organizer", "reader"] as const)(
    "follows two distinct letters with the same Message-ID in one %s cycle",
    async (role) => {
      const db = owned!.db as unknown as Tx;
      const cfg = imapCfg();
      const outside = await rawClient(cfg);
      const adapter = new ImapAdapter(cfg);
      try {
        await outside.mailboxCreate("Projects");
        await outside.mailboxCreate("Archive");
        for (const [title, header] of [
          [titles.archived, sharedId],
          [titles.filed, sharedId],
          [titles.expunged, expungedId],
          [titles.parked, "parked@messages.test"],
        ] as const) {
          await outside.append("INBOX", emlOf({ from: "anna@x.example", subject: title, messageId: header }));
        }
        const [account] = await db.insert(accounts).values({ name: "Outside move" }).returning();
        const accountId = account!.id;
        const [mailbox] = await db
          .insert(mailboxes)
          .values({ accountId, provider: "imap", address: cfg.auth.user })
          .returning();
        const mailboxId = mailbox!.id;
        await db.insert(contacts).values({ accountId, address: "anna@x.example" });
        await adapter.connect();
        if (role === "organizer") await adapter.ensureFolders(FIXTURE_DOOR);
        const repo = makeDrizzleRepo(db);
        const cycle = () =>
          runSyncCycle({
            repo,
            adapter,
            accountId,
            mailboxId,
            role,
            writeAuthority: role === "organizer" ? FIXTURE_LEASE : { noLease: "reader" },
            storageCap: UNMETERED_STORAGE_CAP,
            trustedAuthservIds: new Set<string>(),
          });
        const ctx: ServiceContext = {
          db: dbFor(db as unknown as Db, accountId),
          accountId,
          userId: null,
          now: () => new Date(),
          requestId: "outside-move",
        };
        const mirror = new MemoryMirrorStore();
        await mirror.load();
        let cursor: string | undefined;
        const pull = async () => {
          const sync = new SyncService();
          for (;;) {
            const page = await sync.getChanges(ctx, cursor === undefined ? {} : { since: cursor });
            await mirror.applyResponse(page);
            cursor = page.cursor;
            if (!page.hasMore) return;
          }
        };
        const shown = () => {
          const { newForYou, previouslySeen } = ohboxView(mirror);
          return [...newForYou, ...previouslySeen];
        };
        await cycle();
        await pull();
        expect(
          shown()
            .map((letter) => letter.subject)
            .sort(),
        ).toEqual(Object.values(titles).sort());
        const parked = shown().find((letter) => letter.subject === titles.parked)!;
        const archived = shown().find((letter) => letter.subject === titles.archived)!;
        const filed = shown().find((letter) => letter.subject === titles.filed)!;
        const expunged = shown().find((letter) => letter.subject === titles.expunged)!;
        await new TriageService().setState(ctx, parked.id, { state: "reply_later" });
        await new MessageService().markSeen(ctx, { ids: [archived.id], unread: false });
        await cycle();
        await pull();
        expect(triagePiles(mirror).replyLater.map((row) => row.messageId)).toEqual([parked.id]);
        expect(shown().find((letter) => letter.id === archived.id)?.unread).toBe(false);

        const [first, second] = await uidInFolder(outside, "INBOX", sharedId);
        const [toDelete] = await uidInFolder(outside, "INBOX", expungedId);
        expect(first).toBeGreaterThan(0);
        expect(second).toBeGreaterThan(first!);
        expect(toDelete).toBeGreaterThan(0);
        const lock = await outside.getMailboxLock("INBOX");
        try {
          expect(await outside.messageMove([first!], "Archive", { uid: true })).toBeTruthy();
          expect(await outside.messageMove([second!], "Projects", { uid: true })).toBeTruthy();
          expect(await outside.messageDelete([toDelete!], { uid: true })).toBe(true);
        } finally {
          lock.release();
        }
        expect(await uidInFolder(outside, "Archive", sharedId)).toHaveLength(1);
        expect(await uidInFolder(outside, "Projects", sharedId)).toHaveLength(1);
        expect(await uidInFolder(outside, "INBOX", sharedId)).toHaveLength(0);
        expect(await uidInFolder(outside, "INBOX", expungedId)).toHaveLength(0);
        await cycle();
        await pull();
        expect(
          shown().map((letter) => letter.subject),
          "the two letters left the server inbox",
        ).toEqual([]);
        expect(mirror.get<EngineMessage>("message", archived.id)).toMatchObject({
          folder: "Archive",
          unread: false,
        });
        expect(mirror.get<EngineMessage>("message", filed.id)).toMatchObject({ folder: "Projects" });
        expect(mirror.get("message", expunged.id)).toBeUndefined();

        const [returningUid] = await uidInFolder(outside, "Archive", sharedId);
        expect(returningUid).toBeGreaterThan(0);
        const archive = await outside.getMailboxLock("Archive");
        try {
          expect(await outside.messageMove([returningUid!], "INBOX", { uid: true })).toBeTruthy();
        } finally {
          archive.release();
        }
        expect(await uidInFolder(outside, "INBOX", sharedId)).toHaveLength(1);
        expect(await uidInFolder(outside, "Archive", sharedId)).toHaveLength(0);
        await cycle();
        await pull();
        expect(shown().map((letter) => letter.id)).toEqual([archived.id]);
        expect(shown()[0]?.unread).toBe(false);
        expect(triagePiles(mirror).replyLater.map((row) => row.messageId)).toEqual([parked.id]);
      } finally {
        await adapter.close();
        await outside.logout();
      }
    },
    90_000,
  );
});
