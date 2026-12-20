import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { StaticKeyProvider, createLogger } from "@trafficflow/core";
import { accounts, mailboxCredentials, mailboxes, messages } from "@trafficflow/db";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { throwawayDb } from "@trafficflow/db/testing";
import { CONDSTORE_HOST, CONDSTORE_PORT, probeCondstore } from "../../../packages/core/test/adapters/_imapenv.js";
import { imapDevice } from "../../../packages/organizer/test/perf/worker-clients.js";
import { meter } from "../src/cost-meter.js";
import type { FolderWatchMode } from "../src/config.js";
import { startWorker } from "../src/index.js";

/**
 * A CHANGE OUTSIDE INBOX REACHES THE MIRROR IN SECONDS WITH `TF_FOLDER_WATCH=on`. The real worker
 * on Postgres, an organized mailbox on Dovecot, and another device that flags a filed letter and
 * moves another between two of the person's folders. The poll is ten minutes here, so nothing but
 * the folder watch can bring either change in time. Off and shadow are the controls: the same
 * changes are still unseen when on has long seen them, and shadow counts the wake it does not ring.
 * Afterwards the mailbox goes quiet: the organizer's own lease writes and filing never wake it.
 */
const CONDSTORE = await probeCondstore();
const KP = StaticKeyProvider.fromSecret(Buffer.alloc(32, 11));
const SEEN_MS = 8_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const letter = (n: number) =>
  `Message-ID: <pickup-${n}.${randomUUID()}@x.example>\r\nFrom: anna@x.example\r\nTo: me@x.example\r\n`
  + `Subject: pickup ${n}\r\nDate: ${new Date().toUTCString()}\r\n\r\nhi\r\n`;

async function within(ms: number, check: () => Promise<boolean>): Promise<number | null> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await check()) return Date.now() - start;
    await sleep(100);
  }
  return null;
}

describe.skipIf(!CONDSTORE.ok)("changes outside INBOX on Dovecot, with the folder watch", () => {
  it.each(["on", "off", "shadow"] as const)("TF_FOLDER_WATCH=%s", async (mode: FolderWatchMode) => {
    const fixture = throwawayDb("folder_pickup");
    await fixture.createFromTemplate();
    const owned = makeOwnedDb(fixture.url);
    const user = `t-${randomUUID()}@trafficflow.test`;
    const auth = { user, pass: process.env.IMAP_CONDSTORE_PASS ?? "testpass-password" };
    const other = imapDevice({ host: CONDSTORE_HOST, port: CONDSTORE_PORT, secure: false, auth });
    let worker: Awaited<ReturnType<typeof startWorker>> | undefined;
    let visits = 0;
    try {
      await other.connect();
      for (const folder of ["Work", "Archive"]) await other.mailboxCreate(folder);
      for (let n = 1; n <= 4; n++) await other.append("Work", letter(n));
      const [account] = await owned.db.insert(accounts).values({ name: "folder pickup" }).returning();
      const accountId = account!.id;
      const [box] = await owned.db.insert(mailboxes).values({
        accountId, provider: "imap", address: user, organizerRole: "organizer", organizeConsentedAt: new Date(),
      }).returning();
      const sealed = await KP.encrypt(auth.pass);
      await owned.db.insert(mailboxCredentials).values({
        accountId, mailboxId: box!.id, transport: "imap", secretEnc: sealed.ciphertext, keyVersion: sealed.keyVersion,
        meta: { host: CONDSTORE_HOST, port: CONDSTORE_PORT, secure: false, user },
      });
      const logger = createLogger({
        service: "worker", level: "info",
        sink: (line) => { if (JSON.parse(line).event === "mailbox_visit") visits++; },
      });
      worker = await startWorker({
        databaseUrl: fixture.url, keyProvider: KP, sentDomain: "trafficflow.test", logger,
        pollIntervalMs: 600_000, rosterIntervalMs: 600_000, imapIdle: true, folderWatch: mode, meter: true,
      });
      const row = async (n: number) => (await owned.db.select({ unread: messages.unread, locator: messages.nativeLocator })
        .from(messages).where(and(eq(messages.mailboxId, box!.id), eq(messages.subject, `pickup ${n}`))))[0];
      expect(await within(30_000, async () => (await row(4)) !== undefined), "the first import").not.toBeNull();
      await sleep(3_000);
      meter()?.window();

      const work = await other.getMailboxLock("Work");
      try {
        await other.messageFlagsAdd({ header: { subject: "pickup 1" } }, ["\\Seen"]);
        await other.messageMove({ header: { subject: "pickup 2" } }, "Archive");
      } finally {
        work.release();
      }
      const read = await within(SEEN_MS, async () => (await row(1))?.unread === false);
      const moved = await within(SEEN_MS, async () => (await row(2) as { locator?: { folder?: string } } | undefined)?.locator?.folder === "Archive");
      if (mode === "on") {
        expect(read, "another device's flag in Work").not.toBeNull();
        expect(moved, "another device's move from Work to Archive").not.toBeNull();
      } else {
        expect(read, "the poll is ten minutes away; only the watch could have brought the flag").toBeNull();
        expect(moved).toBeNull();
      }

      await sleep(4_000);
      const window = meter()!.window();
      if (mode === "off") {
        // Off reports nothing of the watch: the fields are left out of the window, not zero.
        expect(Object.keys(window).filter((field) => field.startsWith("folder_"))).toEqual([]);
        expect(window.wakes["folder.notify"]).toBeUndefined();
      } else {
        expect(window.folder_watch_live).toBe(1);
        expect(window.folder_changes).toBeGreaterThanOrEqual(1);
        expect(window.folder_wakes).toBeGreaterThanOrEqual(1);
        expect(window.folder_wakes).toBeLessThanOrEqual(3);
        expect(window.wakes["folder.notify"] ?? 0).toBe(mode === "on" ? window.folder_wakes : 0);
        // A change outside INBOX is served by one full walk; it buys no INBOX check before it.
        expect(window.turns.inbox ?? 0, "INBOX checks for changes outside INBOX").toBe(0);
        if (mode === "on") expect(window.turns.full ?? 0).toBeGreaterThanOrEqual(1);
        expect(window.turns.full ?? 0).toBeLessThanOrEqual(mode === "on" ? window.folder_wakes : 0);
      }

      // An INBOX arrival from a stranger: IDLE brings it, the organizer files it out of INBOX, and
      // the server's report of that MOVE (and of every lease write) is the organizer's own echo.
      await other.append("INBOX", letter(5));
      const filed = await within(SEEN_MS, async () => {
        const folder = (await row(5) as { locator?: { folder?: string } } | undefined)?.locator?.folder;
        return folder !== undefined && folder !== "INBOX";
      });
      expect(filed, "the arrival filed out of INBOX").not.toBeNull();
      await sleep(4_000);
      const quietFrom = visits;
      await sleep(5_000);
      expect(visits - quietFrom, "visits while nothing changed").toBe(0);
      const filing = meter()!.window();
      if (mode !== "off") {
        expect(filing.folder_wakes, "wakes for the organizer's own writes").toBe(0);
        expect(filing.folder_arrivals, "the arrival, left to IDLE").toBeGreaterThanOrEqual(1);
        expect(filing.folder_echoes, "the filing MOVE, heard back").toBeGreaterThanOrEqual(1);
      }
    } finally {
      await worker?.stop();
      await other.logout().catch(() => other.close());
      await owned.close();
      await fixture.drop();
    }
  }, 90_000);
});
