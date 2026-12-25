import { rmSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mailboxes } from "@trafficflow/db";
import { recordAppearedSentFolder, recordAppearedTrashFolder } from "@trafficflow/core/adapters/drizzle-repo";
import type { ImapConfig, MailboxAdapter } from "@trafficflow/core/adapters/imap";
import { freshDataDir } from "./_datadir.js";
import { createSidecar, type AdapterDialContext } from "../src/engine.js";

/**
 * THE LOCAL ENGINE'S DIAL CARRIES THE ROLES ITS LAST ATTACH RECORDED. `mailboxes.sent_folder`,
 * `junk_folder` and `trash_folder` are the second step of the role precedence; a launch that
 * dialled without them would let a name guess move Sent or Trash and then write the move down.
 * Mutation watched red (2026-10-02): dropping `storedFolders` from the engine's `imapConfig`.
 */
const HOUR = 60 * 60 * 1000;

describe("the local engine hands its dial the stored Sent, Junk and Trash", () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

  async function launch(dir: string): Promise<{ cfg: ImapConfig; sidecar: Awaited<ReturnType<typeof createSidecar>> }> {
    let captured: ImapConfig | null = null;
    const sidecar = await createSidecar({
      dataDir: dir,
      imap: { host: "imap.invalid", port: 993, secure: true, auth: { user: "owner@trafficflow.test", pass: "mailbox-unreached-password" } },
      address: "owner@trafficflow.test",
      machineName: "the stored-folders machine",
      pollIntervalMs: 60 * HOUR,
      adapterFactory: (cfg: ImapConfig, _ctx: AdapterDialContext): MailboxAdapter => {
        captured ??= cfg;
        return new Proxy({} as MailboxAdapter, { get: () => (): never => { throw new Error("this test never dials"); } });
      },
      log: () => {},
    });
    expect(captured, "the engine built no dial at all").not.toBeNull();
    return { cfg: captured!, sidecar };
  }

  it("a first launch has nothing stored; the next launch dials with what the attach wrote", async () => {
    const dir = await freshDataDir("ohmail-dial-stored-folders-");
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const first = await launch(dir);
    expect(first.cfg.storedFolders).toEqual({ sent: null, junk: null, trash: null });
    const [mb] = await first.sidecar.db.select({ id: mailboxes.id }).from(mailboxes);
    await first.sidecar.repo.setMailboxSpecialFolders!(mb!.id, {
      sentFolder: "Gesendete Elemente", junkFolder: "Spam", trashFolder: "Papierkorb",
    });
    await first.sidecar.stop();

    const second = await launch(dir);
    cleanups.push(() => second.sidecar.stop().catch(() => undefined));
    expect(second.cfg.storedFolders).toEqual({ sent: "Gesendete Elemente", junk: "Spam", trash: "Papierkorb" });
  }, 60_000);

  it("an 'Envoyés' made after the attach and filled by a cycle is the next launch's stored Sent", async () => {
    const dir = await freshDataDir("ohmail-dial-stored-folders-");
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const first = await launch(dir);
    const [mb] = await first.sidecar.db.select({ id: mailboxes.id, accountId: mailboxes.accountId }).from(mailboxes);
    const adapter = { capabilities: async () => ({ sentFolder: "Envoyés" }) } as never;
    await recordAppearedSentFolder(adapter, first.sidecar.repo, mb!.accountId, mb!.id);
    await first.sidecar.stop();

    const second = await launch(dir);
    cleanups.push(() => second.sidecar.stop().catch(() => undefined));
    expect(second.cfg.storedFolders?.sent).toBe("Envoyés");
  }, 60_000);

  it("a Trash folder made after the attach is written down at the next visit", async () => {
    const dir = await freshDataDir("ohmail-dial-stored-folders-");
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const first = await launch(dir);
    const [mb] = await first.sidecar.db.select({ id: mailboxes.id, accountId: mailboxes.accountId }).from(mailboxes);
    const [before] = await first.sidecar.db.select({ trash: mailboxes.trashFolder }).from(mailboxes);
    expect(before!.trash).toBeNull();
    const adapter = {
      capabilities: async () => ({ sentFolder: null }),
      findSpecialFolders: async () => ({ junk: null, trash: "Papierkorb" }),
    } as never;
    await recordAppearedTrashFolder(adapter, first.sidecar.repo, mb!.accountId, mb!.id);
    const [after] = await first.sidecar.db.select({ trash: mailboxes.trashFolder }).from(mailboxes);
    expect(after!.trash).toBe("Papierkorb");
    await first.sidecar.stop();
  }, 60_000);

  it("a Trash folder that is known stays", async () => {
    const dir = await freshDataDir("ohmail-dial-stored-folders-");
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const first = await launch(dir);
    const [mb] = await first.sidecar.db.select({ id: mailboxes.id, accountId: mailboxes.accountId }).from(mailboxes);
    await first.sidecar.repo.setMailboxSpecialFolders!(mb!.id, {
      junkFolder: null, trashFolder: "Papierkorb", sentFolder: null,
    });
    const adapter = {
      capabilities: async () => ({ sentFolder: null }),
      findSpecialFolders: async () => ({ junk: null, trash: "Gelöschte Objekte" }),
    } as never;
    await recordAppearedTrashFolder(adapter, first.sidecar.repo, mb!.accountId, mb!.id);
    const [row] = await first.sidecar.db.select({ trash: mailboxes.trashFolder }).from(mailboxes);
    expect(row!.trash).toBe("Papierkorb");
    await first.sidecar.stop();
  }, 60_000);

  it("a mailbox without a Trash folder stays without one", async () => {
    const dir = await freshDataDir("ohmail-dial-stored-folders-");
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const first = await launch(dir);
    const [mb] = await first.sidecar.db.select({ id: mailboxes.id, accountId: mailboxes.accountId }).from(mailboxes);
    const adapter = {
      capabilities: async () => ({ sentFolder: null }),
      findSpecialFolders: async () => ({ junk: null, trash: null }),
    } as never;
    await expect(
      recordAppearedTrashFolder(adapter, first.sidecar.repo, mb!.accountId, mb!.id),
    ).resolves.toBeUndefined();
    const [row] = await first.sidecar.db.select({ trash: mailboxes.trashFolder }).from(mailboxes);
    expect(row!.trash).toBeNull();
    await first.sidecar.stop();
  }, 60_000);

  it("while there is no Trash folder the mailbox is asked again after ten minutes, not at every visit", async () => {
    const clock = vi.spyOn(Date, "now");
    try {
      let asks = 0;
      let trash: string | null = null;
      const writes: string[] = [];
      const repo = {
        fillMailboxSentFolder: async () => undefined,
        fillMailboxTrashFolder: async (_account: string, _mailbox: string, path: string) => { writes.push(path); },
      };
      const adapter = {
        capabilities: async () => ({ sentFolder: "Sent" }),
        findSpecialFolders: async () => { asks += 1; return { junk: null, trash }; },
      } as never;
      const start = 1_800_000_000_000;
      const visit = async (minutes: number) => {
        clock.mockReturnValue(start + minutes * 60_000);
        await recordAppearedTrashFolder(adapter, repo, "acc-1", "mb-1");
      };
      await visit(0);
      trash = "Papierkorb";
      await visit(5);
      expect({ asks, writes }).toEqual({ asks: 1, writes: [] });
      await visit(10);
      expect({ asks, writes }).toEqual({ asks: 2, writes: ["Papierkorb"] });
    } finally {
      clock.mockRestore();
    }
  });

  it("a known Trash folder is not asked for again", async () => {
    const seen = { asks: 0, writes: 0 };
    const repo = { fillMailboxTrashFolder: async () => { seen.writes += 1; } };
    const adapter = { findSpecialFolders: async () => { seen.asks += 1; return { junk: null, trash: "Papierkorb" }; } } as never;
    await recordAppearedTrashFolder(adapter, repo, "acc-1", "mb-1");
    await recordAppearedTrashFolder(adapter, repo, "acc-1", "mb-1");
    expect(seen).toEqual({ asks: 1, writes: 1 });
  });

  it("a server that refuses the ask is not asked at every visit", async () => {
    let asks = 0;
    const repo = { fillMailboxTrashFolder: async () => undefined };
    const adapter = { findSpecialFolders: async () => { asks += 1; throw new Error("LIST refused"); } } as never;
    await expect(recordAppearedTrashFolder(adapter, repo, "acc-1", "mb-1")).rejects.toThrow("LIST refused");
    await recordAppearedTrashFolder(adapter, repo, "acc-1", "mb-1");
    expect(asks).toBe(1);
  });
});
