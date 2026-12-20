import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { ImapFlow } from "imapflow";
import { ImapAdapter } from "../../src/adapters/imap.js";
import { FolderWatch, type FolderWatchEvent } from "../../src/adapters/imap-notify.js";
import type { ImapConfig } from "../../src/adapters/imap-types.js";
import { CONDSTORE_HOST, CONDSTORE_PORT, greenmailConfig, probeCondstore, waitFor } from "./_imapenv.js";
import { FIXTURE_DOOR } from "./_door.js";

/**
 * THE FOLDER WATCH ON A REAL SERVER. Dovecot answers RFC 5465 NOTIFY; another device's flag, delivery
 * and move outside INBOX each ask for a visit within seconds, an INBOX arrival is left to IDLE, and
 * the mailbox connection's own writes (reported through `onFolderWrite`) and the organizer's record
 * folder ask for nothing. GreenMail, without NOTIFY, opens the connection once and leaves it.
 */
function dovecotConfig(): ImapConfig {
  return {
    host: CONDSTORE_HOST, port: CONDSTORE_PORT, secure: false,
    auth: { user: `t-${randomUUID()}@trafficflow.test`, pass: "testpass-password" },
  };
}

const CONDSTORE = await probeCondstore();
const letter = (subject: string) => `Message-ID: <${randomUUID()}@x.example>\r\nFrom: anna@x.example\r\nSubject: ${subject}\r\n\r\nhi\r\n`;
const ASK_MS = 5_000;

const open: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const c of open.splice(0).reverse()) await c().catch(() => undefined); });

async function device(cfg: ImapConfig): Promise<ImapFlow> {
  const c = new ImapFlow({ host: cfg.host, port: cfg.port, secure: cfg.secure, auth: cfg.auth, logger: false });
  await c.connect();
  open.push(() => c.logout());
  return c;
}

function watching(cfg: ImapConfig, adapter: ImapAdapter, writes: Map<string, number>) {
  const events: FolderWatchEvent[] = [];
  let changes = 0;
  const watch = new FolderWatch({
    config: cfg, retryMs: 200,
    ignore: (path) => adapter.isOrganizerRecordFolder(path),
    ownWrite: (path, at) => at - (writes.get(path) ?? -Infinity) <= 5_000,
    onChange: () => { changes++; },
    onEvent: (event) => { events.push(event); },
  });
  open.push(() => watch.close());
  watch.start();
  return { events, changes: () => changes };
}

describe.skipIf(!CONDSTORE.ok)("the folder watch on Dovecot (NOTIFY)", () => {
  it("asks for another device's flag, delivery and move outside INBOX, and for nothing of its own", async () => {
    const cfg = dovecotConfig();
    const other = await device(cfg);
    for (const folder of ["Work", "Archive"]) await other.mailboxCreate(folder);
    for (let i = 0; i < 3; i++) await other.append("Work", letter(`work ${i}`));
    const writes = new Map<string, number>();
    const adapter = new ImapAdapter(cfg, { onFolderWrite: (path) => writes.set(path, Date.now()) });
    await adapter.connect();
    open.push(() => adapter.close());
    await adapter.ensureFolders(FIXTURE_DOOR);
    const w = watching(cfg, adapter, writes);
    await waitFor(() => w.events.includes("opened"), ASK_MS);
    // NOTIFY answers before its tagged OK; give the server its first change check.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const asked = async (act: () => Promise<unknown>) => {
      const before = w.changes();
      const start = Date.now();
      await act();
      await waitFor(() => w.changes() > before, ASK_MS);
      return Date.now() - start;
    };
    const lock = await other.getMailboxLock("Work");
    try {
      expect(await asked(() => other.messageFlagsAdd("1", ["\\Seen"]))).toBeLessThan(ASK_MS);
      expect(await asked(() => other.append("Archive", letter("filed by a rule")))).toBeLessThan(ASK_MS);
      expect(await asked(() => other.messageMove("2", "Archive"))).toBeLessThan(ASK_MS);
    } finally {
      lock.release();
    }

    // An INBOX arrival is IDLE's; the mailbox connection's own STORE is an echo.
    const settled = w.changes();
    await other.append("INBOX", letter("arrival"));
    await waitFor(() => w.events.includes("arrival"), ASK_MS);
    const status = await other.status("Work", { uidValidity: true });
    await adapter.setFlags({ folder: "Work", ref: `${status.uidValidity}:3` }, { seen: true }, FIXTURE_DOOR);
    expect(writes.has("Work")).toBe(true);
    await waitFor(() => w.events.includes("echo"), ASK_MS);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(w.changes()).toBe(settled);
    expect(w.events).not.toContain("failed");
  }, 40_000);
});

describe("the folder watch on a server without NOTIFY (GreenMail)", () => {
  it("opens once, says so, and never dials again", async () => {
    const cfg = greenmailConfig();
    const adapter = new ImapAdapter(cfg);
    const w = watching(cfg, adapter, new Map());
    await waitFor(() => w.events.includes("unsupported"), ASK_MS);
    await waitFor(() => w.events.includes("closed"), ASK_MS);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(w.events.filter((e) => e === "opened")).toHaveLength(1);
    expect(w.changes()).toBe(0);
  }, 20_000);
});
