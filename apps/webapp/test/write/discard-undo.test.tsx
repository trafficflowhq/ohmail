/** @vitest-environment jsdom */
/**
 * DISCARD WITHOUT ASKING, WITH UNDO, on the composition's own doors: the discard goes at the press as the shipped
 * Cancel does after its question, and Undo puts the words back through the new-letter door, as a new row. Today's Cancel
 * (the old view's question, then the press) offers nothing back.
 */
import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_COMPOSE, readComposeDraft, resetComposerForTest } from "@ohmail/app-logic/writing/compose";
import { UNDO_MS } from "@ohmail/app-logic/press";
import { forwardSubject, MutationRejectedError, OhmailEngine, type SyncChange } from "@ohmail/client-engine";
import type { EngineDraft, EngineMutation } from "@ohmail/wire";
import en from "../../messages/en.json";
import { act, message, replyDraft, storeWith, stubDom } from "../_draft-shell.js";
import { letter } from "../_handoff-steps.js";
import { mountWriting, rounds, unmountWritings } from "../_write-1-writing.js";

const LETTER = { ...EMPTY_COMPOSE, to: "lena@example.invalid, ", subject: "Friday", body: "Shall we meet at noon?" };

beforeEach(() => {
  try {
    window.localStorage.clear();
    window.sessionStorage.clear();
  } catch {
    /* storage blocked */
  }
  stubDom();
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => true });
});
afterEach(async () => {
  await unmountWritings();
  resetComposerForTest();
});

describe("a new letter's discard", () => {
  it("goes at once, says so with Undo for the press window, and Undo puts the words back", async () => {
    const w = await mountWriting();
    await act(async () => w.now().onComposeFields(LETTER));
    await rounds(4);
    await act(async () => w.now().discardCompose());
    await rounds(6);
    expect(w.now().compose.body).toBe("");
    expect(readComposeDraft("acc-1")?.body ?? "").toBe("");
    const said = w.reports.find((r) => r.message === en.compose.toastDiscard);
    expect(said?.options?.action).toBe(en.ohbox.undo);
    expect(said?.options?.duration).toBe(UNDO_MS);
    await act(async () => said!.options!.onAction!());
    await rounds(6);
    expect(window.location.hash).toBe("#/compose");
    expect({ to: w.now().compose.to, subject: w.now().compose.subject, body: w.now().compose.body }).toEqual({
      to: LETTER.to,
      subject: LETTER.subject,
      body: LETTER.body,
    });
    expect(readComposeDraft("acc-1")?.body).toBe(LETTER.body);
  });

  it("offers nothing back for an empty letter, nor for today's Cancel", async () => {
    const w = await mountWriting();
    await act(async () => w.now().discardCompose());
    await rounds(6);
    expect(w.reports.filter((r) => r.options?.onAction)).toEqual([]);
    window.location.hash = "#/compose";
    await act(async () => w.now().onComposeFields(LETTER));
    await rounds(4);
    await act(async () => w.now().cancelCompose());
    await rounds(6);
    expect(w.now().compose.body).toBe("");
    expect(w.reports.filter((r) => r.options?.onAction)).toEqual([]);
  });
});

describe("a letter whose send is not confirmed", () => {
  it("is kept: its discard says it is not confirmed and offers nothing back", async () => {
    const row = letter("d-a", "Plans for Friday", "Shall we meet at noon?");
    const w = await mountWriting({ drafts: [row] });
    await act(async () => w.now().openDraft(row));
    await rounds(6);
    Object.assign(w.refuseSend, { on: true, unverified: true });
    await act(async () => w.now().sendCompose());
    await rounds(30);
    expect(w.now().discardKeepsCompose()).toBe("held");
    await act(async () => w.now().discardCompose());
    await rounds(6);
    expect(w.reports.map((r) => r.message)).toContain(en.compose.discardHeld);
    expect(w.reports.filter((r) => r.message === en.compose.toastDiscard)).toEqual([]);
  });
});

describe("a reply's discard", () => {
  it("closes the reply, says so with Undo, and Undo opens it again with its words", async () => {
    const w = await mountWriting({ messages: [message("m1")], hash: "#/ohbox" });
    await act(async () => w.now().openReply("m1"));
    await rounds(4);
    await act(async () => w.now().onReplyBody({ text: "Noon works.", html: "" }));
    await rounds(4);
    await act(async () => w.now().discardReply());
    await rounds(6);
    expect(w.replyTo()).toBeNull();
    const said = w.reports.find((r) => r.message === en.compose.toastDiscard);
    expect(said?.options?.duration).toBe(UNDO_MS);
    await act(async () => said!.options!.onAction!());
    await rounds(6);
    expect(w.replyTo()).toBe("m1");
    expect(w.now().replyBody.text).toBe("Noon works.");
  });

  it.each([true, false])("keeps both replies when opening the restored draft (save succeeds: %s)", async (save) => {
    const w = await mountWriting({ messages: [message("m1")], hash: "#/ohbox" });
    await act(async () => w.now().openReply("m1"));
    await act(async () => w.now().onReplyBody({ text: "Noon works.", html: "" }));
    await act(async () => w.now().discardReply());
    await rounds(6);
    const undo = w.reports.find((r) => r.message === en.compose.toastDiscard)!.options!.onAction!;
    await act(async () => w.now().openReply("m1"));
    await act(async () => w.now().onReplyBody({ text: "How about one?", html: "" }));
    await act(async () => undo());
    await rounds(6);
    const drafts = () => w.engine.read().list<EngineDraft>("draft");
    expect(drafts().map((d) => d.body)).toEqual(["Noon works."]);
    if (!save) vi.spyOn(w.engine, "mutate").mockRejectedValueOnce(new Error("save failed"));
    await act(async () => w.now().openDraft(drafts()[0]!));
    await rounds(8);
    if (save) {
      expect(w.now().replyBody.text).toBe("Noon works.");
      expect(drafts().map((d) => d.body).sort()).toEqual(["How about one?", "Noon works."]);
    } else {
      expect(w.now().replyBody.text).toBe("How about one?");
      expect(drafts().map((d) => d.body)).toEqual(["Noon works."]);
      expect(w.reports.map((r) => r.message)).toContain(en.drafts.reopenBlockedUnsaved);
    }
  });

  it("words taken out of a saved reply stay out when the restored one is opened at once", async () => {
    const w = await mountWriting({ messages: [message("m1")], hash: "#/ohbox" });
    await act(async () => w.now().openReply("m1"));
    await act(async () => w.now().onReplyBody({ text: "Noon works.", html: "" }));
    await act(async () => w.now().discardReply());
    await rounds(6);
    const undo = w.reports.find((r) => r.message === en.compose.toastDiscard)!.options!.onAction!;
    await act(async () => w.now().openReply("m1"));
    await act(async () => w.now().onReplyBody({ text: "How about one?", html: "" }));
    await act(async () => undo());
    await rounds(6);
    const drafts = () => w.engine.read().list<EngineDraft>("draft");
    const restored = drafts().find((d) => d.body === "Noon works.")!;
    await waitFor(() => expect(drafts().some((d) => d.body === "How about one?")).toBe(true), { timeout: 8_000 });
    await act(async () => w.now().onReplyBody({ text: "", html: "" }));
    await act(async () => w.now().openDraft(restored));
    await rounds(8);
    expect(w.now().replyBody.text).toBe("Noon works.");
    expect(drafts().map((d) => d.body).sort()).toEqual(["", "Noon works."]);
  }, 20_000);

  it("offers nothing back for a reply with no words", async () => {
    const w = await mountWriting({ messages: [message("m1")], hash: "#/ohbox" });
    await act(async () => w.now().openReply("m1"));
    await rounds(4);
    await act(async () => w.now().discardReply());
    await rounds(6);
    expect(w.replyTo()).toBeNull();
    expect(w.reports.filter((r) => r.options?.onAction)).toEqual([]);
  });
});

async function openWithFile(mode: "reply" | "forward" | "new" = "reply", queued = false) {
  const parent = message("parent");
  const row: EngineDraft = {
    ...replyDraft("original", parent.id, "Keep this note"), contentRevision: "before",
    ...(mode === "forward" ? {
      inReplyToMessageId: null, forwardOfMessageId: parent.id, forwardParts: ["part"],
      subject: forwardSubject(parent.subject), threadId: null,
    } : {}),
    ...(mode === "new" ? { inReplyToMessageId: null, threadId: null } : {}),
    files: [{ id: "file", filename: "plan.pdf", contentType: "application/pdf", sizeBytes: 30,
      contentSha256: "a".repeat(64), pieces: 1, received: 1, ready: true, keptUntil: parent.updatedAt }],
    attachmentNames: ["plan.pdf"],
  };
  const store = await storeWith([parent], [row]);
  const gate = Promise.withResolvers<void>();
  const sent: EngineMutation[] = [];
  let seq = 100_000;
  let offline = queued;
  const unexpected = async (): Promise<never> => { throw Error("unexpected file request"); };
  const engine = new OhmailEngine({ store, adapter: {
    draftFiles: { kept: async () => true, announce: unexpected, piece: unexpected, remove: unexpected, read: unexpected },
    sync: async () => ({ changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "one", hasMore: false, serverTime: row.updatedAt }),
    mutate: async m => {
      if (offline) throw new MutationRejectedError("offline", { code: "network", retryable: true });
      sent.push(m);
      if (m.kind === "draft_discard") {
        await gate.promise;
        if (queued) throw new MutationRejectedError("changed", { code: "draft_changed", status: 409, retryable: false });
        return { changes: [{ type: "draft", id: row.id, op: "delete", entity: null, updatedAt: row.updatedAt, seq: ++seq } as SyncChange], seq };
      }
      if (m.kind !== "draft_save") throw Error("unexpected request");
      const id = m.draftId ?? (m.filesOf ? "restored" : "other");
      const entity = { ...row, id, body: m.body, files: m.filesOf === row.id ? row.files : [] };
      return { changes: [{ type: "draft", id, op: "create", entity, updatedAt: row.updatedAt, seq: ++seq } as SyncChange], seq, entityId: id };
    },
    withdrawSend: async () => ({ outcome: "unsupported" }),
    fetchBody: async () => null,
  } });
  const w = await mountWriting({ account: { engine, mailboxId: row.mailboxId }, hash: "#/ohbox" });
  await engine.draftFilesUp!.kept();
  await act(async () => mode === "forward" ? w.now().openForward(parent.id) : w.now().openDraft(row));
  await rounds(4);
  const files = () => (mode === "new" ? w.now().compose.attachments ?? [] : w.now().replyAttachments).map(f => f.filename);
  expect(files()).toEqual(["plan.pdf"]);
  const release = async () => {
    await act(async () => { gate.resolve(); offline = false; await engine.flushPending(); });
    await rounds(4);
  };
  return { w, sent, release, row, files };
}

async function discardWithFile(mode: "reply" | "forward" = "reply", queued = false) {
  const { w, sent, release, row } = await openWithFile(mode, queued);
  await act(async () => w.now().discardReply());
  await rounds(4);
  const undo = async () => {
    await act(async () => w.reports.find(r => r.message === en.compose.toastDiscard)!.options!.onAction!());
    await rounds(4);
  };
  const saves = () => sent.filter(m => m.kind === "draft_save");
  return { w, undo, sent, release, saves, row };
}

describe("Undo with a reply file", () => {
  it("reply Undo waits for discard and restores its file once", async () => {
    const { w, undo, sent, release, saves } = await discardWithFile();
    await undo();
    expect(w.replyTo()).toBeNull();
    expect(saves()).toEqual([]);
    await release();
    await waitFor(() => expect(saves()).toHaveLength(1), { timeout: 4000 });
    expect(sent[0]).toMatchObject({ kind: "draft_discard", undoFileIds: ["file"], ifContentRevision: "before" });
    expect(saves()[0]).toMatchObject({ filesOf: "original", draftId: null, body: "Keep this note" });
    expect(w.now().replyAttachments.map(f => f.filename)).toEqual(["plan.pdf"]);
  });

  it("forward Undo keeps its own file and its original message parts apart", async () => {
    const { w, undo, release, saves } = await discardWithFile("forward");
    await release();
    await undo();
    await waitFor(() => expect(saves()).toHaveLength(1), { timeout: 4000 });
    expect(saves()[0]).toMatchObject({ filesOf: "original", forwardOfMessageId: "parent", forwardParts: ["part"] });
    expect(w.now().replyAttachments.map(f => f.filename)).toEqual(["plan.pdf"]);
  });

  it("Undo beside another reply keeps a separate draft with the right files", async () => {
    const { w, undo, release, saves } = await discardWithFile();
    await release();
    await act(async () => w.now().openReply("parent"));
    await rounds(4);
    await act(async () => w.now().onReplyBody({ text: "Another answer", html: "" }));
    await undo();
    expect(w.now().replyBody.text).toBe("Another answer");
    expect(w.now().replyAttachments).toEqual([]);
    expect(saves()[0]).toMatchObject({ draftId: null, filesOf: "original" });
    const copy = w.engine.confirmedDraft("restored")!;
    expect(copy.files?.map(f => f.id)).toEqual(["file"]);
    await waitFor(() => expect(w.engine.confirmedDraft("other")?.body).toBe("Another answer"), { timeout: 4000 });
    expect(w.engine.confirmedDraft("other")?.files).toEqual([]);
    await act(async () => w.now().openDraft(copy));
    await rounds(4);
    expect(w.now().replyBody.text).toBe("Keep this note");
    expect(w.now().replyAttachments.map(f => f.filename)).toEqual(["plan.pdf"]);
  });

  it("a queued refusal leaves the changed reply and its files alone", async () => {
    const { w, row, undo, release, saves, sent } = await discardWithFile("reply", true);
    vi.spyOn(w.engine, "withdrawQueued").mockResolvedValue("on_the_wire");
    await undo();
    await act(async () => { await storeWith([], [{ ...row, body: "Changed", contentRevision: "after" }], w.store); });
    await release();
    expect(sent).toEqual([expect.objectContaining({ kind: "draft_discard", undoFileIds: ["file"] })]);
    expect(w.engine.confirmedDraft(row.id)).toMatchObject({ body: "Changed", files: row.files });
    expect(w.replyTo()).toBeNull();
    expect(saves()).toEqual([]);
  });
});

it.each(["reply", "forward", "new"] as const)("a file the server would not take off comes back once (%s)", async (mode) => {
  const { w, files } = await openWithFile(mode);
  await act(async () => {
    if (mode === "new") w.now().onComposeFields({ ...w.now().compose, attachments: [] });
    else w.now().setReplyAttachments([]);
  });
  await waitFor(() => expect(w.reports.map(r => r.message)).toContain(en.compose.fileNotRemoved.replace("{filename}", "plan.pdf")));
  await rounds(4);
  expect(files()).toEqual(["plan.pdf"]);
});
