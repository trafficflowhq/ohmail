/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { MemoryMirrorStore } from "@ohmail/client-engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDraftReply, type DraftReplyWire } from "../../src/writing/draft-reply.js";
import { readReplyDraft, readReplyVersions, writeReplyDraft } from "../../src/writing/mail-send.js";

const MESSAGE = "m1";
const OWNER = "acc-1";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

function openReply(wire: DraftReplyWire, store: MemoryMirrorStore, owner: string) {
  return renderHook(() =>
    useDraftReply({
      owner,
      wire,
      t: (key) => key,
      workingBody: (id) => readReplyDraft(id, owner),
      recovery: {
        store,
        activeReply: MESSAGE,
        rowOf: () => null,
        isActive: (id) => id === MESSAGE,
      },
      onDraft: (draft, id, _of, versions) => {
        const selected = versions?.shown === "yours" ? versions.yours : draft;
        return writeReplyDraft(id, selected, owner, versions);
      },
    }),
  );
}

describe("recovering a paid reply in the shared composer", () => {
  it.each([
    "purchase",
    "from text",
    "read",
    "cleanup",
    "kept on server",
    "keeper refused",
    "discarded",
  ] as const)("reopens the original purchase after an interrupted %s", async (step) => {
    const requests: string[] = [];
    const revision = "r".repeat(64);
    const html = "<p><strong>Drafted words</strong></p>";
    let stored = false;
    const discardStoredProposal = vi.fn(async (_id: string, guardedRevision: string) => {
      expect(guardedRevision).toBe(revision);
      expect(readReplyVersions(MESSAGE, OWNER)?.draft).toMatchObject({ text: "Drafted words", html });
      if (step === "kept on server" && requests.length === 1)
        throw new TypeError("The cleanup never arrived.");
      stored = false;
      if (step === "cleanup") throw new TypeError("The cleanup answer was lost.");
    });
    const read = vi.fn(async () => {
      if (step === "read" && requests.length === 1) throw new TypeError("The read answer was lost.");
      if (!stored) throw Object.assign(new Error("The proposal is gone."), { status: 404 });
      return { body: "Drafted words", html, contentRevision: revision };
    });
    const buy = async (key: string) => {
      if (!requests.includes(key)) stored = true;
      requests.push(key);
      if ((step === "purchase" || step === "from text" || step === "discarded") && requests.length === 1) {
        throw new TypeError("The purchase answer was lost.");
      }
      return { draftId: "proposal" };
    };
    const fromText = vi.fn<Exclude<DraftReplyWire["fromText"], "none">>(async (_body, key) => buy(key));
    const wire: DraftReplyWire = {
      configured: () => true,
      create: async (_id, key) => buy(key),
      read,
      discardStoredProposal,
      confirmReplyWords: async (key) => {
        expect(localStorage.getItem(key)).toContain("Drafted words");
        return step !== "keeper refused" || requests.length > 1;
      },
      fromText: step === "from text" ? fromText : "none",
    };
    const store = new MemoryMirrorStore();
    await store.load();
    writeReplyDraft(MESSAGE, { text: "My reply", html: "" }, OWNER);
    const first = openReply(wire, store, OWNER);
    await act(async () => {
      const control = first.result.current!;
      const typed = readReplyDraft(MESSAGE, OWNER);
      if (step === "from text" && control.fromText !== "none") control.fromText(MESSAGE, typed.text, typed);
      else control.press(MESSAGE, typed);
    });
    expect(requests).toHaveLength(1);
    if (step === "keeper refused") {
      expect(stored).toBe(true);
      expect(discardStoredProposal).not.toHaveBeenCalled();
    }
    first.unmount();
    if (step === "discarded") stored = false;

    const other = openReply(wire, store, "other-account");
    await act(async () => {
      await Promise.resolve();
    });
    expect(requests).toHaveLength(1);
    other.unmount();

    const reopened = openReply(wire, store, OWNER);
    await waitFor(() => {
      expect(requests).toHaveLength(2);
      expect(reopened.result.current?.phase).toBe("closed");
    });
    expect(requests[1] === requests[0]).toBe(true);
    expect(stored).toBe(false);
    expect(discardStoredProposal).toHaveBeenCalledTimes(
      step === "discarded" ? 0 : step === "kept on server" ? 2 : 1,
    );
    if (step === "from text") {
      expect(fromText.mock.calls.map(([body]) => body)).toEqual([
        { text: "My reply", inReplyToMessageId: MESSAGE, proposalOnly: true },
        { text: "My reply", inReplyToMessageId: MESSAGE, proposalOnly: true },
      ]);
    }
    if (step === "purchase" || step === "from text" || step === "read") {
      expect(readReplyDraft(MESSAGE, OWNER).text).toBe("My reply");
    }
    if (step === "discarded") expect(readReplyVersions(MESSAGE, OWNER)).toBeUndefined();
    else
      expect(readReplyVersions(MESSAGE, OWNER)).toMatchObject({
        yours: { text: "My reply" },
        draft: { text: "Drafted words", html },
      });
  });
});
