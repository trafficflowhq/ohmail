import { describe, expect, it } from "vitest";
import { ImapAdapter } from "../../src/adapters/imap.js";
import { OHMAIL_FOLDERS } from "../../src/adapters/imap-types.js";
import { META_FOLDER } from "../../src/adapters/organizer-lease.js";
import {
  makeProfileDoc, readOrganizerProfile, writeOrganizerProfile, type RawProfileMessage,
} from "../../src/adapters/organizer-profile.js";
import { FIXTURE_DOOR } from "./_door.js";
import { greenmailConfig } from "./_imapenv.js";

const identity = { mailboxId: "bridge", installId: "first" };
const helpers = [META_FOLDER, ...OHMAIL_FOLDERS];

function mailbox(
  paths: string[], delimiter = "/", prefix = "", responseText = "invalid mailbox name: operation not allowed",
) {
  const created: string[] = [];
  const unsubscribed: string[] = [];
  const client = {
    capabilities: new Map(),
    namespace: { prefix, delimiter },
    async list() {
      return paths.map((path) => ({ path, delimiter, flags: new Set<string>() }));
    },
    async mailboxCreate(path: string) {
      created.push(path);
      if (!path.startsWith("Folders" + delimiter)) {
        throw Object.assign(new Error("Command failed"), {
          responseStatus: "NO", responseText,
        });
      }
      paths.push(path);
      return { path };
    },
    async mailboxUnsubscribe(path: string) { unsubscribed.push(path); },
  };
  const adapter = new ImapAdapter(greenmailConfig(), { client });
  return { adapter, created, unsubscribed };
}

describe("organizer folders on Proton Mail Bridge", () => {
  it.each(["lease", "profile"])("retries a refused %s CREATE once under Folders and files there", async (first) => {
    const { adapter, created, unsubscribed } = mailbox(["INBOX", "Folders", "Labels"]);
    await adapter.connect();
    const io = first === "lease" ? adapter.leaseIo(identity) : adapter.profileIo(identity);
    await io.ensureMetaFolder();
    await adapter.ensureFolders(FIXTURE_DOOR);
    await adapter.leaseIo(identity).ensureMetaFolder();
    expect(created).toEqual([META_FOLDER, ...helpers.map((name) => "Folders/" + name)]);
    expect(unsubscribed).toEqual(["Folders/ohmail/_meta"]);
    expect(adapter.organizerFoldersNeedCheck()).toBe(false);
    expect(adapter.toServerPath("ohmail/Screener")).toBe("Folders/ohmail/Screener");
    expect(adapter.toServerPath("Labels/Work")).toBe("Labels/Work");
    expect(adapter.toServerPath("Folders/Work")).toBe("Folders/Work");
  });

  it.each(["permission denied", "quota exceeded", "temporary failure"])(
    "does not try Folders after an unrelated NO: %s", async (reply) => {
      const { adapter, created } = mailbox(["INBOX", "Folders", "Labels"], "/", "", reply);
      await adapter.connect();
      await expect(adapter.leaseIo(identity).ensureMetaFolder()).rejects.toMatchObject({
        op: "organizer_folders_unavailable", cause: { responseText: reply },
      });
      expect(created).toEqual([META_FOLDER]);
      expect(adapter.toServerPath("ohmail/Screener")).toBe("ohmail/Screener");
    },
  );

  it("uses the first personal namespace once, including its delimiter", async () => {
    const { adapter, created } = mailbox(["INBOX"], ".", "Folders.");
    await adapter.connect();
    await adapter.leaseIo(identity).ensureMetaFolder();
    await adapter.ensureFolders(FIXTURE_DOOR);
    expect(created).toEqual(helpers.map((name) => "Folders." + name.replace("/", ".")));
    expect(adapter.toCanonical("Folders.ohmail.News")).toBe("ohmail/News");
  });

  it("finds the settings folder on a second device and keeps the piles out of personal mail", async () => {
    const paths = ["INBOX", "Folders/Work", ...helpers.map((name) => "Folders/" + name)];
    const { adapter, created } = mailbox(paths);
    await adapter.connect();
    await adapter.leaseIo({ ...identity, installId: "second" }).ensureMetaFolder();
    await adapter.ensureFolders(FIXTURE_DOOR);
    expect(created).toEqual([]);
    expect(adapter.toCanonical("Folders/ohmail/Screener")).toBe("ohmail/Screener");
    expect(adapter.toCanonical("Folders/Work")).toBe("Folders/Work");
    expect(adapter.toServerPath("ohmail/Receipts")).toBe("Folders/ohmail/Receipts");
    const ordinary = mailbox(["INBOX", "Folders", "Labels", ...helpers, "Folders/ohmail/_meta"]);
    await ordinary.adapter.connect();
    await ordinary.adapter.leaseIo(identity).ensureMetaFolder();
    await ordinary.adapter.ensureFolders(FIXTURE_DOOR);
    expect(ordinary.created).toEqual([]);
    expect(helpers.map((name) => ordinary.adapter.toServerPath(name))).toEqual(helpers);
  });

  it("records the chosen root in this mailbox's shared settings", async () => {
    const { adapter } = mailbox(["INBOX", "Folders/ohmail/_meta"]);
    await adapter.connect();
    const io = adapter.profileIo(identity);
    const messages: RawProfileMessage[] = [];
    io.listMeta = async () => ({ messages: messages.slice(), claims: [] });
    io.appendProfile = async (raw) => { messages.push({ raw, ref: 1 }); };
    const doc = makeProfileDoc(
      { screener: [], rules: [], notifyRules: [], awayResponder: null, tagNames: ["work"], signature: null },
      { updatedAt: new Date(), producer: { kind: "desktop", version: "fixture" } },
    );
    expect(await writeOrganizerProfile({ io, doc, installId: identity.installId })).toMatchObject({ written: true });
    expect(await readOrganizerProfile(io)).toMatchObject({
      state: "found", doc: { folderRoot: "Folders/ohmail", tagNames: ["work"] },
    });
  });
});
