/** @vitest-environment jsdom */
/**
 * WHAT AN AI DRAFT IS MADE OF, through the reply as a person writes it: their own words, and never the received letter
 * quoted under them or a draft the model wrote before.
 */
import type { Editor as TiptapEditor } from "@tiptap/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import { resetComposerForTest } from "@ohmail/app-logic/writing/compose";
import type { DraftReplyWire } from "@ohmail/app-logic/writing/draft-reply";
import en from "../../messages/en.json";
import { act, message, stubDom } from "../_draft-shell.js";
import { pasteInto } from "../fixtures/rich-editor-driver.js";
import { mountWriting, rounds, unmountWritings, type WritingWorld } from "../_write-1-writing.js";

const W = en.write;
const LETTER = "Dear Ms Lindner\n\nThank you for the clear explanation. Everything is settled now.\n\nKind regards\nMoritz Vogt";

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  stubDom();
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => true });
});
afterEach(async () => {
  await unmountWritings();
  resetComposerForTest();
});

/** Every purchase in order: a reply to the letter, or a draft made of words. Each answers a draft of its own. */
function drafter() {
  const asked: ("the letter" | { words: string })[] = [];
  const bodies: Parameters<Exclude<DraftReplyWire["fromText"], "none">>[0][] = [];
  const answer = async () => ({ proposal: { mailboxId: "mb1", subject: "Re: x", body: `Draft ${asked.length} is here.`, html: null, rationale: "" } });
  const wire: DraftReplyWire = {
    configured: () => true,
    create: async () => { asked.push("the letter"); return answer(); },
    read: async () => ({ body: "" }),
    fromText: async (body) => { bodies.push(body); asked.push({ words: body.text }); return answer(); },
  };
  return { wire, asked, bodies };
}

async function open(body: string, draftWire: DraftReplyWire, before?: WritingWorld): Promise<WritingWorld> {
  const world = await mountWriting({
    messages: [
      message("m0", { threadId: "t-m1", date: "2026-09-26T08:29:00.000Z", body: "Dear Mr Vogt\n\nHere is how it works." }),
      message("m1", { body }),
    ],
    hash: "#/ohbox", sheet: ["m1"], draftWire, scope: "own-words", ...(before ? { store: before.store } : {}),
  });
  await act(async () => world.now().openReply("m1"));
  await rounds(6);
  await screen.findByRole("textbox", { name: W.reply.text });
  return world;
}
const editor = (): TiptapEditor =>
  (screen.getByRole("textbox", { name: W.reply.text }) as HTMLElement & { editor: TiptapEditor }).editor;
const write = async (words: string): Promise<void> => {
  await act(async () => { editor().commands.insertContentAt(1, words); });
  await rounds(2);
};
const press = async (name: string): Promise<void> => {
  await act(async () => { fireEvent.click(await screen.findByRole("button", { name })); });
  await rounds(4);
};
/** The person's hand in the shown quote: `typed` after the line that reads `line`, or the line taken out. */
async function inQuote(line: string, typed: string | null): Promise<void> {
  const found: { from: number; to: number }[] = [];
  editor().state.doc.descendants((node, pos) => {
    if (node.isText && node.text === line) found.push({ from: pos, to: pos + node.nodeSize });
  });
  expect(found).toHaveLength(1);
  await act(async () => {
    if (typed === null) editor().commands.deleteRange(found[0]!);
    else editor().commands.insertContentAt(found[0]!.to, ` ${typed}`);
  });
  await rounds(2);
}
async function draft(label: string): Promise<void> {
  await press(label);
  await act(async () => {
    fireEvent.click(within(screen.getByRole("menu", { name: label })).getByRole("menuitem", { name: label }));
  });
  await rounds(10);
}

describe("a draft from the person's words", () => {
  it.each(["looked at", "changed and put back"])("leaves out a quote that was only %s, also where the letter ends in a web address", async (how) => {
    const d = drafter();
    const world = await open(`${LETTER}\nhttps://verein.example`, d.wire);
    await press(W.history.show);
    if (how !== "looked at") {
      await press(W.history.edit);
      await inQuote("Kind regards", null);
      await press(W.history.restore);
    }
    await press(W.history.hide);
    await write("Glad it helped");
    expect(world.now().replyBody).toEqual({ text: "Glad it helped", html: "" });
    await draft(W.draft.fromText);
    await draft(W.draft.again);
    expect(d.asked).toEqual([{ words: "Glad it helped" }, { words: "Glad it helped" }]);
  });

  it("leaves out the received words of a quote the person changed, and keeps what they typed into it", async () => {
    const d = drafter();
    const world = await open(LETTER, d.wire);
    await write("Glad it helped");
    await press(W.history.show);
    await press(W.history.edit);
    await inQuote("Thank you for the clear explanation. Everything is settled now.", "Good to hear.");
    expect(world.now().replyBody.text).toContain("Everything is settled now.");
    await draft(W.draft.fromText);
    expect(d.asked).toEqual([{ words: "Glad it helped\n\nGood to hear." }]);
  });

  const SENTENCE = "Thank you for the clear explanation. Everything is settled now.";
  it.each([
    ["a sentence of it", SENTENCE, {}],
    // The server takes the quote of an older app out below such a line, so this app says that the text is all theirs.
    ["all of it under a line like the one above a quote", `Moritz Vogt · Sun 27 Sep 2026, 10:29\n${LETTER}`, { ownWordsOnly: true }],
  ])("keeps what they pasted from the letter: %s", async (_what, pasted, said) => {
    const d = drafter();
    await open(LETTER, d.wire);
    await act(async () => { pasteInto(editor().view.dom, { text: pasted }); });
    await write("Answer this: ");
    await draft(W.draft.fromText);
    expect(d.bodies).toEqual([{ text: `Answer this: ${pasted}`, inReplyToMessageId: "m1", proposalOnly: true, ...said }]);
  });

  it("answers the letter where the changed quote is all there is", async () => {
    const d = drafter();
    const world = await open(LETTER, d.wire);
    await press(W.history.show);
    await press(W.history.edit);
    await inQuote("Kind regards", null);
    expect(world.now().replyBody.text).toContain("Thank you for the clear explanation.");
    expect(screen.queryByRole("button", { name: W.draft.fromText })).toBeNull();
    await draft(W.draft.verb);
    expect(d.asked).toEqual(["the letter"]);
  });
});

describe("Draft again", () => {
  it("asks about the letter again where nothing was typed, also after the quote was changed under the draft", async () => {
    const d = drafter();
    await open(LETTER, d.wire);
    await draft(W.draft.verb);
    await press(W.history.show);
    await press(W.history.edit);
    await inQuote("Kind regards", null);
    await draft(W.draft.again);
    expect(d.asked).toEqual(["the letter", "the letter"]);
  });

  it.each([["before", 0], ["after", 2_300]])(
    "does not take the draft for the person's words where the page is loaded again %s its first save; an edited draft is theirs",
    async (_when, saved) => {
      const d = drafter();
      const settle = async (world: WritingWorld): Promise<void> => {
        await act(async () => new Promise((done) => setTimeout(done, saved)));
        await rounds(6);
        await world.unmount();
        resetComposerForTest();
      };
      const first = await open(LETTER, d.wire);
      await draft(W.draft.verb);
      expect(editor().getText()).toBe("Draft 1 is here.");
      await settle(first);

      const second = await open(LETTER, d.wire, first);
      expect(editor().getText()).toBe("Draft 1 is here.");
      await draft(W.draft.again);
      expect(d.asked).toEqual(["the letter", "the letter"]);
      await write("Yes. ");
      await settle(second);

      await open(LETTER, d.wire, second);
      await draft(W.draft.fromText);
      expect(d.asked.at(-1)).toEqual({ words: "Yes. Draft 2 is here." });
    },
    20_000,
  );
});
