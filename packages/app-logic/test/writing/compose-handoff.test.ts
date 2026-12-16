/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineDraft } from "@ohmail/wire";
import {
  COMPOSER_KEY,
  EMPTY_COMPOSE,
  clearSupersededComposeCopies,
  composeDraftKey,
  composeRowKey,
  composeSessionId,
  handOffComposer,
  holdsSig,
  markComposeRowHolds,
  recoverClosedComposeRow,
  moveComposeWindow,
  readComposeDraft,
  readComposeRow,
  resetComposerForTest,
  setComposerScope,
  writeComposeDraft,
  writeComposeRow,
} from "@ohmail/app-logic/writing/compose";

const account = "invented-owner";
function startTab(id: string): void {
  resetComposerForTest();
  window.sessionStorage.setItem(COMPOSER_KEY, id);
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  resetComposerForTest();
});
afterEach(() => vi.restoreAllMocks());

it("keeps both unsynced drafts when two tabs close before a new tab opens", () => {
  const first = "Notes for the garden";
  const second = "Notes for the kitchen";
  startTab("first");
  readComposeDraft(account);
  writeComposeDraft({ ...EMPTY_COMPOSE, body: first }, account);
  startTab("second");
  readComposeDraft(account);
  writeComposeDraft({ ...EMPTY_COMPOSE, body: second }, account);

  startTab("first");
  expect(readComposeDraft(account).body).toBe(first);
  window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
  startTab("second");
  expect(readComposeDraft(account).body).toBe(second);
  window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));

  const recovered: string[] = [];
  for (const tab of ["reopened-one", "reopened-two", "reopened-three"]) {
    startTab(tab);
    recovered.push(readComposeDraft(account).body);
  }
  expect(recovered.sort()).toEqual(["", first, second]);
});

it("keeps the original scratch buffer if its close-time copy cannot be written", () => {
  const body = "The only copy of these notes";
  startTab("first");
  writeComposeDraft({ ...EMPTY_COMPOSE, body }, account);
  const original = composeDraftKey(account);
  expect(readComposeDraft(account).body).toBe(body);
  const save = Storage.prototype.setItem;
  const denied = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    if (key.startsWith("ohmail.ui.compose.") && key !== original) {
      throw new DOMException("Fixture quota exhausted", "QuotaExceededError");
    }
    return save.call(this, key, value);
  });

  handOffComposer();
  expect.soft(denied).toHaveBeenCalled();
  const kept = JSON.parse(window.localStorage.getItem(original) ?? "null");
  expect(kept?.body).toBe(body);
});

it("keeps a handed-off draft intact when a new composer cannot accept its row", () => {
  const body = "Notes before closing this tab";
  startTab("leaving");
  writeComposeDraft({ ...EMPTY_COMPOSE, body }, account);
  const session = composeSessionId(account);
  writeComposeRow("saved-row", account);
  handOffComposer();

  startTab("refused");
  const rowKey = composeRowKey(account);
  const save = Storage.prototype.setItem;
  const denied = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    if (key === rowKey) throw new DOMException("Fixture quota exhausted", "QuotaExceededError");
    return save.call(this, key, value);
  });
  expect(readComposeDraft(account).body).toBe("");
  expect(readComposeRow(account)).toBeNull();
  expect(denied).toHaveBeenCalledWith(rowKey, "saved-row");
  denied.mockRestore();

  startTab("recovered");
  expect(readComposeDraft(account).body).toBe(body);
  expect(composeSessionId(account)).toBe(session);
  expect(readComposeRow(account)).toBe("saved-row");

  startTab("empty");
  expect(readComposeDraft(account).body).toBe("");
});

it("reloads a detached composer with its latest text and the same saved draft", () => {
  startTab("other");
  writeComposeDraft({ ...EMPTY_COMPOSE, body: "Another window's draft" }, account);
  handOffComposer();

  startTab("initial");
  setComposerScope("detached", true);
  const sameSession = composeSessionId(account);
  writeComposeRow("saved-row", account);
  writeComposeDraft({ ...EMPTY_COMPOSE, subject: "Latest subject", body: "Latest body" }, account);
  handOffComposer();

  startTab("reloaded");
  setComposerScope("detached", true);
  expect(readComposeDraft(account)).toMatchObject({ subject: "Latest subject", body: "Latest body" });
  expect(readComposeRow(account)).toBe("saved-row");
  expect(composeSessionId(account)).toBe(sameSession);
});

it("moves both draft versions and remembered file names with the saved row", () => {
  startTab("source");
  const session = composeSessionId(account);
  writeComposeRow("saved-row", account);
  const draftVersions = {
    yours: { text: "My own words", html: "<p>My own words</p>" },
    draft: { text: "Suggested words", html: "<p>Suggested words</p>", aiDraft: true },
    shown: "draft" as const,
  };
  expect(
    writeComposeDraft(
      {
        ...EMPTY_COMPOSE,
        draftVersions,
        missingAttachmentNames: ["Reattach me.txt"],
      },
      account,
    ),
  ).toBe(true);
  expect(moveComposeWindow(account, "source", "destination")).toBe(true);

  startTab("destination");
  setComposerScope("destination", true);
  expect(readComposeDraft(account)).toMatchObject({
    draftVersions,
    missingAttachmentNames: ["Reattach me.txt"],
  });
  expect(readComposeRow(account)).toBe("saved-row");
  expect(composeSessionId(account)).toBe(session);
});

it("reopens the matching draft row with edits left inside the autosave pause", () => {
  startTab("primary");
  readComposeDraft(account);
  startTab("detached");
  const saved = { ...EMPTY_COMPOSE, subject: "Earlier subject", body: "Earlier words" };
  const latest = { ...saved, subject: "Latest subject", body: "Latest words" };
  const session = composeSessionId(account);
  writeComposeRow("matching-row", account);
  writeComposeDraft(saved, account);
  markComposeRowHolds({ row: "matching-row", sig: holdsSig(saved), rev: "saved-revision" }, account);
  writeComposeDraft(latest, account);
  handOffComposer();

  startTab("primary");
  const opened = vi.fn();
  recoverClosedComposeRow(account, "different-row", () => true, opened);
  expect(opened).toHaveBeenLastCalledWith(null);
  recoverClosedComposeRow("unrelated-owner", "matching-row", () => true, opened);
  expect(opened).toHaveBeenLastCalledWith(null);
  recoverClosedComposeRow(account, "matching-row", () => true, opened);
  expect(opened).toHaveBeenLastCalledWith({
    fields: expect.objectContaining(latest),
    revision: "saved-revision",
  });
  expect(readComposeRow(account)).toBe("matching-row");
  expect(composeSessionId(account)).toBe(session);
  recoverClosedComposeRow(account, "matching-row", () => true, opened);
  expect(opened).toHaveBeenLastCalledWith(null);
});

describe("a copy of a saved version the row has moved past", () => {
  const saved = {
    ...EMPTY_COMPOSE,
    subject: "Garden notes",
    body: "The seedlings are ready.",
    fromMailboxId: "mb1",
  };
  /** This tab bound to the row at `rev`, holding `fields`. */
  function holdRow(fields = saved, rev = "rev-saved"): void {
    readComposeDraft(account);
    composeSessionId(account);
    writeComposeRow("row", account);
    writeComposeDraft(saved, account);
    markComposeRowHolds({ row: "row", sig: holdsSig(saved), fromMailboxId: "mb1", rev, seq: 10 }, account);
    if (fields !== saved) writeComposeDraft(fields, account);
  }
  const rowAt =
    (contentRevision: string, seq = 11) =>
    () =>
      ({
        id: "row",
        mailboxId: "mb1",
        contentRevision,
        seq,
        subject: saved.subject,
        body: saved.body,
        html: null,
        to: [],
        cc: [],
        bcc: [],
      }) as EngineDraft & { seq: number };
  const copies = () => Object.keys(window.localStorage).filter((key) => key.includes(":handoff:"));

  it("a closed tab's copy with nothing typed since its save is dropped once the row is newer", () => {
    startTab("closed");
    holdRow();
    handOffComposer();
    startTab("fresh");
    clearSupersededComposeCopies(account, rowAt("unknown-revision", 10));
    expect(copies(), "a different revision without a later sequence").toHaveLength(1);
    clearSupersededComposeCopies(account, () => undefined);
    expect(copies(), "a row this mirror does not hold").toHaveLength(1);
    clearSupersededComposeCopies(account, rowAt("rev-newer"));
    expect(copies()).toEqual([]);
    expect(readComposeDraft(account).body).toBe("");
  });

  it("a closed tab's copy with words typed after its save is kept over a newer row", () => {
    startTab("closed");
    holdRow({ ...saved, body: `${saved.body} Use the side door.` });
    handOffComposer();
    startTab("fresh");
    clearSupersededComposeCopies(account, rowAt("rev-newer"));
    expect(copies()).toHaveLength(1);
    expect(readComposeDraft(account).body).toContain("Use the side door.");
  });

  it("a copy this page took from a closed tab goes when read at a mount; this tab's own copy stays", () => {
    startTab("own");
    holdRow();
    clearSupersededComposeCopies(account, rowAt("rev-newer"), true);
    expect(readComposeRow(account), "this tab's own letter after a reload").toBe("row");

    startTab("closed");
    holdRow();
    handOffComposer();
    startTab("fresh");
    expect(readComposeRow(account), "the closed tab's letter taken by this page").toBe("row");
    clearSupersededComposeCopies(account, rowAt("rev-newer"));
    expect(readComposeRow(account), "a live editor's binding").toBe("row");
    clearSupersededComposeCopies(account, rowAt("rev-newer"), true);
    expect(readComposeRow(account)).toBeNull();
    expect(readComposeDraft(account).body).toBe("");
  });
});

it("a mirror behind the saved handoff cannot declare it superseded", () => {
  const newest = { ...EMPTY_COMPOSE, body: "Words from the later acknowledged save." };
  startTab("origin");
  composeSessionId(account);
  writeComposeDraft(newest, account);
  writeComposeRow("row", account);
  markComposeRowHolds(
    { row: "row", sig: holdsSig(newest), fromMailboxId: null, rev: "later-opaque-revision", seq: 10 },
    account,
  );
  handOffComposer();
  startTab("behind");
  const behind = () =>
    ({ mailboxId: "mb1", contentRevision: "earlier-opaque-revision", seq: 9 }) as EngineDraft & {
      seq: number;
    };
  clearSupersededComposeCopies(account, behind);
  expect(readComposeDraft(account).body).toBe(newest.body);
});

it("superseding a saved body preserves separately typed words in its other version", () => {
  const saved = {
    ...EMPTY_COMPOSE,
    body: "The displayed saved body.",
    html: "<p>The displayed saved body.</p>",
  };
  const alternate = "The only copy of the words I typed myself.";
  startTab("author");
  composeSessionId(account);
  writeComposeRow("row", account);
  writeComposeDraft(
    {
      ...saved,
      draftVersions: {
        yours: { text: alternate, html: "<p>" + alternate + "</p>" },
        draft: { text: saved.body, html: saved.html, aiDraft: true },
        shown: "draft",
      },
    },
    account,
  );
  markComposeRowHolds(
    { row: "row", sig: holdsSig(saved), fromMailboxId: null, rev: "saved", seq: 10 },
    account,
  );
  handOffComposer();
  startTab("recovery");
  const newer = () =>
    ({ mailboxId: "mb1", contentRevision: "later", seq: 11 }) as EngineDraft & { seq: number };
  clearSupersededComposeCopies(account, newer);
  expect(readComposeDraft(account).draftVersions?.yours.text).toBe(alternate);
});

it("keeps only file names through repeated reloads until the last file is removed", () => {
  startTab("writing");
  setComposerScope(account);
  const file = { filename: "photo.jpg", contentType: "image/jpeg", contentBase64: "abcd".repeat(1500000) };
  expect(writeComposeDraft({ ...EMPTY_COMPOSE, attachments: [file] }, account)).toBe(true);
  const restored = readComposeDraft(account);
  expect(restored.missingAttachmentNames).toEqual([file.filename]);
  expect(restored.holdMissingAttachments).toBe(true);
  expect(restored.attachments).toEqual([]);
  expect(window.localStorage.getItem(composeDraftKey(account))).not.toContain("contentBase64");
  writeComposeDraft(restored, account);
  expect(readComposeDraft(account).missingAttachmentNames).toEqual([file.filename]);
  writeComposeDraft({ ...restored, missingAttachmentNames: [] }, account);
  expect(readComposeDraft(account).missingAttachmentNames).toBeUndefined();
});
