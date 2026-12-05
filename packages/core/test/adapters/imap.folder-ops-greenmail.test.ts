import { afterEach, describe, expect, it } from "vitest";
import { ImapFlow } from "imapflow";
import { ImapAdapter } from "../../src/adapters/imap.js";
import { greenmailConfig, eml } from "./_imapenv.js";
import { FIXTURE_DOOR } from "./_door.js";

/** The server's own folder list, used for every assertion about the landed IMAP state. */
async function listServer(cfg: ReturnType<typeof greenmailConfig>): Promise<string[]> {
  const client = new ImapFlow({ host: cfg.host, port: cfg.port, secure: cfg.secure, auth: cfg.auth, logger: false });
  await client.connect();
  try {
    return (await client.list()).map((mailbox) => mailbox.path);
  } finally {
    await client.logout();
  }
}

describe("folder verbs on a real IMAP server", () => {
  let adapter: ImapAdapter | undefined;

  afterEach(async () => {
    await adapter?.close();
    adapter = undefined;
  });

  it("creates, moves, renames and deletes a folder on GreenMail", async () => {
    const cfg = greenmailConfig();
    adapter = new ImapAdapter(cfg);
    await adapter.connect();

    const suffix = `lane-${Date.now()}`;
    const source = `Folders-${suffix}-source`;
    const destination = `Folders-${suffix}-destination`;
    const renamed = `Folders-${suffix}-renamed`;
    expect(await adapter.createFolder(source, FIXTURE_DOOR)).toBe(source);
    expect(await adapter.createFolder(destination, FIXTURE_DOOR)).toBe(destination);

    const client = new ImapFlow({ host: cfg.host, port: cfg.port, secure: cfg.secure, auth: cfg.auth, logger: false });
    await client.connect();
    try {
      await client.append(source, eml({ from: "folder-test@example.test", subject: "move", messageId: `${suffix}@example.test` }));
    } finally {
      await client.logout();
    }

    const moved = await adapter.moveAll(source, destination, FIXTURE_DOOR);
    expect(moved.refused).toBe(false);
    expect(moved.moved).toBe(1);
    expect(await adapter.deleteFolder(source, moved.fence, FIXTURE_DOOR)).toBe("deleted");
    expect(await adapter.renameFolder(destination, renamed, FIXTURE_DOOR)).toBe("renamed");

    const emptied = await adapter.moveAll(renamed, "INBOX", FIXTURE_DOOR);
    expect(emptied.refused).toBe(false);
    expect(emptied.moved).toBe(1);
    expect(emptied.fence).not.toBeNull();
    expect(await adapter.deleteFolder(renamed, emptied.fence, FIXTURE_DOOR)).toBe("deleted");

    const folders = await listServer(cfg);
    expect(folders).not.toContain(source);
    expect(folders).not.toContain(destination);
    expect(folders).not.toContain(renamed);
  });
});
