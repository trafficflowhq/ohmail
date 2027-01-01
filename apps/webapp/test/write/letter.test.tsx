/** @vitest-environment jsdom */
/**
 * THE NEW LETTER OVER TODAY'S COMPOSITION: `write`'s Letter (with the plain editor) drawn on the composer record
 * through `writingOf`. A letter leaves once however Send is pressed; a refused recipient is said before Send and Send
 * rests; the words typed in the new view are the composition's, kept across a remount; offline, the letter waits
 * and says so.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import type { EngineDraft } from "@ohmail/wire";
import { setFormatWords } from "@ohmail/app-logic/text";
import { EMPTY_COMPOSE, readComposeDraft, readComposeRow, resetComposerForTest, writeComposeDraft, writeComposeRow, clearComposeDraft } from "@ohmail/app-logic/writing/compose";
import { goCompose } from "@ohmail/app-logic/writing/compose-door";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { COMPOSE_ATTACH_MAX_TOTAL_BYTES, COMPOSE_FILE_TYPE, IndexedDbMirrorStore, type ImageQualityLevel } from "@ohmail/client-engine";
import { UNDO_MS } from "@ohmail/app-logic/press";
import en from "../../messages/en.json";
import { dayIn, pickDay } from "../../../../packages/app/test/calendar/pick-day.js";
import { act, message, ROSTER, storeWith, stubDom } from "../_draft-shell.js";
import { SENDER_NAME_WAIT_MS } from "@ohmail/app-logic/writing/sender-names";
import { letter } from "../_handoff-steps.js";
import type { DraftReplyWire } from "@ohmail/app-logic/writing/draft-reply";
import { mountWriting as mountWritingSurface, openSignature, rounds, unmountWritings, type AskedAccount, type WritingWorld } from "../_write-1-writing.js"; // Write over parts that stay (share write-1): today's words and keys leave

const W = en.write;

async function mountWriting(options: Parameters<typeof mountWritingSurface>[0]) {
  const world = await mountWritingSurface(options);
  await within(world.el).findByRole("textbox", { name: W.text });
  return world;
}

/* Write's text is the ground's rich editor (ProseMirror): a drop asks the page which place is under the pointer,
   which every browser answers and jsdom does not. Nothing is under it here. */
if (typeof document.elementFromPoint !== "function") document.elementFromPoint = () => null;

/* The view and its editor are modules of their own: here before the first case, whose wait is for the drawn page. */
beforeAll(async () => {
  await Promise.all([import("../../../../packages/app/src/write/Letter.js"), import("@ohmail/app/write/editor")]);
}, 60_000);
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

const sendButton = (): HTMLButtonElement =>
  within(screen.getByRole("toolbar", { name: W.verbs })).getByRole("button", { name: W.send }) as HTMLButtonElement;
const sends = (w: WritingWorld): number => w.sent.filter((m) => m.kind === "mail_send").length;
const sendAnnouncements = () => within(letterRegion()).queryAllByRole("status")
  .map((status) => status.textContent)
  .filter((text) => text === W.status.sending || text === W.status.offline);

/** The Tiptap editor behind Write's rich text box (ProseMirror's view stamps it on its own element). */
type RichBox = HTMLElement & {
  editor?: { chain(): { selectAll(): { insertContent(w: string): { run(): boolean } } }; getText(): string };
};
/** The letter's text box: the ground's rich editor, as every host mounts it. */
function richText(): NonNullable<RichBox["editor"]> {
  const box = screen.getByRole("textbox", { name: W.text }) as RichBox;
  if (!box.editor) throw new Error("the letter's text box is no rich editor");
  return box.editor;
}
/** A person writes `words` in place of what the letter's text held (over a whole selection). */
const writeText = (words: string): void => void richText().chain().selectAll().insertContent(words).run();

async function typeLetter(to: string, body: string): Promise<void> {
  const typed = screen.getByRole("combobox", { name: W.to }) // the To line offers people: a combobox;
  await act(async () => {
    fireEvent.change(typed, { target: { value: to } });
  });
  await act(async () => {
    fireEvent.keyDown(typed, { key: "Enter" });
  });
  await act(async () => {
    fireEvent.change(screen.getByRole("textbox", { name: W.subject }), { target: { value: "Friday" } });
  });
  await act(async () => {
    writeText(body);
  });
  await rounds(2);
}

describe("the new letter", () => {
  it("leaves once: a double press on Send and a held Mod+Enter put one send on the wire", async () => {
    const w = await mountWriting({ view: true });
    await typeLetter("lena@example.invalid", "Shall we meet at noon?");
    w.sendGate.wait = new Promise(() => undefined);
    await act(async () => {
      fireEvent.click(sendButton());
      fireEvent.click(sendButton());
    });
    const text = screen.getByRole("textbox", { name: W.text });
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        fireEvent.keyDown(text, { key: "Enter", ctrlKey: true, repeat: i > 0 });
      });
    }
    await rounds(10);
    expect(sends(w)).toBe(1);
    expect(sendButton().disabled).toBe(true);
    expect(sendAnnouncements()).toEqual([]);
    expect(screen.getByText(en.compose.sending)).toBeTruthy();
  });

  it("Mod+Enter from the subject sends once, however long it is held", async () => {
    const w = await mountWriting({ view: true });
    await typeLetter("lena@example.invalid", "From the subject line.");
    const subject = screen.getByRole("textbox", { name: W.subject });
    w.sendGate.wait = new Promise(() => undefined);
    for (let i = 0; i < 2; i += 1) {
      await act(async () => {
        fireEvent.keyDown(subject, { key: "Enter", ctrlKey: true, repeat: i > 0 });
      });
    }
    await rounds(10);
    expect(sends(w)).toBe(1);
  });

  it("Escape from a field leaves the letter and sends nothing", async () => {
    const w = await mountWriting({ view: true });
    await typeLetter("lena@example.invalid", "Kept for later.");
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("textbox", { name: W.subject }), { key: "Escape" });
    });
    await rounds(4);
    expect(window.location.hash).not.toBe("#/compose");
    expect(sends(w)).toBe(0);
  });

  it("says a refused recipient under the people before Send, marks it, and Send rests", async () => {
    const w = await mountWriting({ view: true });
    await typeLetter("petra@makersfest", "Hello");
    expect(screen.getByText(W.refused.replace("{list}", "petra@makersfest"))).toBeTruthy();
    expect(screen.getByRole("button", { name: "petra@makersfest" }).getAttribute("aria-invalid")).toBe("true");
    expect(sendButton().disabled).toBe(true);
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(4);
    expect(sends(w)).toBe(0);
  });

  it("keeps the words typed in the new view in the composition: they stand after a remount", async () => {
    const w = await mountWriting({ view: true });
    await typeLetter("lena@example.invalid", "Words worth keeping.");
    expect(readComposeDraft("acc-1")?.body).toBe("Words worth keeping.");
    await w.unmount();
    await mountWriting({ view: true, store: w.store });
    await rounds(4);
    expect(richText().getText()).toBe("Words worth keeping.");
    fireEvent.click(screen.getByRole("button", { name: "Emoji" }));
    fireEvent.click(screen.getByRole("menuitem", { name: W.marks.emojiNames.smile }));
    expect(richText().getText()).toContain("\u{1F642}");

    await unmountWritings();
    resetComposerForTest();

    const body = "Hello,\n\nFriday works.";
    const legacy = '<p style="margin:0">Hello,</p><p style="margin:0"></p><p style="margin:0">Friday works.</p>';
    const generatedRow = { ...letter("saved-generated-letter", "Friday", body), html: legacy, rationale: "Drafted from your text" };
    for (const provenance of ["marked", "linked", "browser-only"] as const) {
      const linked = provenance === "linked";
      const scope = provenance + "-generated-letter";
      writeComposeDraft({
        ...EMPTY_COMPOSE,
        to: "workshop@example.invalid,",
        subject: "Friday",
        body,
        html: legacy,
        ...(provenance === "marked" ? { aiDraft: true } : {}),
      }, scope);
      if (linked) writeComposeRow(generatedRow.id, scope);
      const restored = await mountWriting({ view: true, scope, drafts: linked ? [generatedRow] : [] });
      await rounds(4);
      await act(async () => { fireEvent.click(sendButton()); });
      await rounds(10);
      const sent = restored.sent.find((m) => m.kind === "mail_send");
      expect(sent?.body).toBe(body);
      expect(sent?.html).toBe('<p style="margin:0">Hello,<br /><br />Friday works.</p>');
      await unmountWritings();
      resetComposerForTest();
    }

    const { serializeDraftBody } = await import("../../../../packages/services/src/outbound-html.js");
    const authored = serializeDraftBody("<p>Workshop notes</p><p></p><p>Friday works.</p>");
    const row = { ...letter("saved-workshop-letter", "Workshop", authored.text), html: authored.html, rationale: null };
    const manualScope = "restored-authored-letter";
    const manual = await mountWriting({ view: true, drafts: [row], scope: manualScope });
    await act(async () => manual.now().openDraft(row));
    await rounds(6);
    expect(manual.now().compose.html).toBe(authored.html);
    const stored = readComposeDraft(manualScope);
    expect(stored.html).toBe(authored.html);
    expect(stored.aiDraft).toBe(false);
    await manual.unmount();

    // The same draft may have been buffered before the browser recorded provenance.
    const { aiDraft: _unrecorded, ...older } = stored;
    writeComposeDraft(older, manualScope);

    const reloaded = await mountWriting({ view: true, store: manual.store, scope: manualScope });
    await rounds(6);
    expect(reloaded.now().compose.html).toBe(authored.html);
    await act(async () => { fireEvent.click(sendButton()); });
    await rounds(10);
    expect(reloaded.sent.find((m) => m.kind === "mail_send")).toMatchObject({
      body: authored.text, html: authored.html,
    });
  });

  it("draws the sender's signature under the text; written over in place, the send carries the new words", async () => {
    const w = await mountWriting({ view: true, signatures: { mb1: "Lena\nMakers Fest" } });
    await typeLetter("lena@example.invalid", "See you there.");
    await openSignature();
    const signed = screen.getByRole("textbox", { name: W.signature.label });
    expect(signed.textContent).toBe("Lena\nMakers Fest");
    await act(async () => {
      signed.textContent = "Lena, on the road";
      fireEvent.blur(signed);
    });
    await rounds(2);
    expect(w.now().compose.sig).toEqual({ kind: "edited", text: "Lena, on the road" });
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(10);
    const sent = w.sent.find((m) => m.kind === "mail_send") as { body?: string } | undefined;
    expect(sent?.body).toContain("Lena, on the road");
    expect(sent?.body).not.toContain("Makers Fest");
  });

  it("a signature written over and sent by Mod+Enter from inside it: the send carries the words on screen", async () => {
    const w = await mountWriting({ view: true, signatures: { mb1: "Lena\nMakers Fest" } });
    await typeLetter("lena@example.invalid", "See you there.");
    await openSignature();
    const signed = screen.getByRole("textbox", { name: W.signature.label });
    await act(async () => {
      signed.focus();
      signed.textContent = "Lena, on the road";
      fireEvent.input(signed);
    });
    await act(async () => {
      fireEvent.keyDown(signed, { key: "Enter", ctrlKey: true });
    });
    await rounds(10);
    expect(sends(w)).toBe(1);
    const wire = JSON.stringify(w.sent.find((m) => m.kind === "mail_send"));
    expect(wire).toContain("Lena, on the road");
    expect(wire).not.toContain("Makers Fest");
  });

  it("a signature written over and left by Escape from inside it: the kept letter keeps the words on screen", async () => {
    const w = await mountWriting({ view: true, signatures: { mb1: "Lena\nMakers Fest" } });
    await typeLetter("lena@example.invalid", "See you there.");
    await openSignature();
    const signed = screen.getByRole("textbox", { name: W.signature.label });
    await act(async () => {
      signed.focus();
      signed.textContent = "Lena, on the road";
      fireEvent.input(signed);
    });
    await act(async () => {
      fireEvent.keyDown(signed, { key: "Escape" });
    });
    await rounds(10);
    expect(window.location.hash).not.toBe("#/compose");
    expect(readComposeDraft("acc-1")?.sig).toEqual({ kind: "edited", text: "Lena, on the road" });
    expect(sends(w)).toBe(0);
  });

  it("takes the signature off this letter alone", async () => {
    const w = await mountWriting({ view: true, signatures: { mb1: "Lena" } });
    await openSignature();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.signature.remove }));
    });
    await rounds(2);
    expect(w.now().compose.sig).toEqual({ kind: "removed" });
    expect(screen.queryByRole("textbox", { name: W.signature.label })).toBeNull();
  });

  it("taking the signature off says so with Undo, and Undo writes it back as it was written", async () => {
    const w = await mountWriting({ view: true, signatures: { mb1: "Lena\nMakers Fest" } });
    await openSignature();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.signature.remove }));
    });
    await rounds(2);
    const said = w.reports.find((r) => r.message === en.compose.signatureRemoved);
    expect(said?.options?.action).toBe(en.ohbox.undo);
    expect(said?.options?.duration).toBe(UNDO_MS);
    await act(async () => said!.options!.onAction!());
    await rounds(4);
    await openSignature();
    const signed = screen.getByRole("textbox", { name: W.signature.label });
    expect(signed.textContent).toBe("Lena\nMakers Fest");
  });

  it("the Undo of a signature removed on a letter that is gone writes nothing back", async () => {
    const w = await mountWriting({
      view: true,
      signatures: { mb1: "Lena\nMakers Fest" },
    });
    // The signature is written over first, so the state the Undo holds is words that would show if written.
    await openSignature();
    const signed = screen.getByRole("textbox", { name: W.signature.label }) as HTMLElement;
    await act(async () => {
      signed.focus();
      signed.textContent = "Lena, on the road";
      fireEvent.input(signed);
    });
    await rounds(2);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.signature.remove }));
    });
    await rounds(2);
    const said = w.reports.find((r) => r.message === en.compose.signatureRemoved);
    await act(async () => w.now().discardCompose());
    await rounds(6);
    await act(async () => said!.options!.onAction!());
    await rounds(4);
    expect(w.now().compose.sig).toBeUndefined();
    expect(JSON.stringify(readComposeDraft("acc-1") ?? {})).not.toContain("on the road");
  });

  it("the Undo of a removal on a letter that is gone does not touch the next letter's removal", async () => {
    const w = await mountWriting({
      view: true,
      signatures: { mb1: "Lena\nMakers Fest" },
      drafts: [letter("d-second", "The next letter", "Its own words.")],
    });
    // The signature is written over first, so the state the Undo holds is words that would show if written.
    await openSignature();
    const signed = screen.getByRole("textbox", { name: W.signature.label }) as HTMLElement;
    await act(async () => {
      signed.focus();
      signed.textContent = "Lena, on the road";
      fireEvent.input(signed);
    });
    await rounds(2);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.signature.remove }));
    });
    await rounds(2);
    const said = w.reports.find((r) => r.message === en.compose.signatureRemoved);
    await act(async () => w.now().discardCompose());
    await rounds(6);
    // A new letter takes the composer while the first Undo is still open, and takes its own signature off.
    await act(async () => w.now().openDraft(letter("d-second", "The next letter", "Its own words.")));
    await rounds(6);
    await openSignature();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.signature.remove }));
    });
    await rounds(2);
    await act(async () => said!.options!.onAction!());
    await rounds(4);
    expect(w.now().compose.sig).toEqual({ kind: "removed" });
    expect(screen.queryByRole("textbox", { name: W.signature.label })).toBeNull();
    expect(JSON.stringify(readComposeDraft("acc-1") ?? {})).not.toContain("on the road");
  });

  it("one press on a formatted signature's Edit, which says what a change costs, opens its words for writing", async () => {
    const w = await mountWriting({
      view: true,
      signatures: { mb1: "Lena\nMakers Fest" },
      signaturesHtml: { mb1: "<p><strong>Lena</strong><br>Makers Fest</p>" },
    });
    expect(screen.queryByRole("textbox", { name: W.signature.label })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.signature.editFormattedName }));
    });
    await rounds(2);
    const field = screen.getByRole("textbox", { name: W.signature.label });
    expect(field.textContent).toBe("Lena\nMakers Fest");
    expect(document.activeElement).toBe(field);
    expect(screen.queryByRole("group", { name: W.signature.label })).toBeNull();
    expect(w.now().compose.sig ?? { kind: "following" }).toEqual({ kind: "following" });
    await act(async () => {
      field.textContent = "Lena\nMakers Fest 2027";
      fireEvent.input(field);
    });
    await rounds(2);
    expect(w.now().compose.sig).toEqual({ kind: "edited", text: "Lena\nMakers Fest 2027" });
  });

  it("one press on a plain signature's Edit puts the caret in it, and its line offers Done and Remove signature", async () => {
    await mountWriting({ view: true, signatures: { mb1: "Lena\nMakers Fest" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.signature.editName }));
    });
    await rounds(2);
    const field = screen.getByRole("textbox", { name: W.signature.label });
    expect(document.activeElement).toBe(field);
    expect(screen.getByRole("button", { name: W.signature.done })).toBeTruthy();
    expect(screen.getByRole("button", { name: W.signature.remove })).toBeTruthy();
  });

  it("a plain letter with a formatted signature is sent with the signature's formatting and the letter's words", async () => {
    const w = await mountWriting({
      view: true,
      signatures: { mb1: "Lena\nMakers Fest" },
      signaturesHtml: { mb1: '<p><strong>Lena</strong><br><a href="https://makers.example">Makers Fest</a></p>' },
    });
    await typeLetter("lena@example.invalid", "See you <there> & then.");
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(10);
    const sent = w.sent.find((m) => m.kind === "mail_send") as { body?: string; html?: string | null } | undefined;
    expect(sent?.body).toContain("See you <there> & then.");
    expect(sent?.body).toContain("Makers Fest");
    expect(sent?.html).toContain("See you &lt;there&gt; &amp; then.");
    expect(sent?.html).toContain("<strong>Lena</strong>");
    expect(sent?.html).toContain('<a href="https://makers.example">Makers Fest</a>');
  });

  it("a signature written down to nothing stays, empty; typed again it keeps the new words, and a send carries none", async () => {
    const w = await mountWriting({ view: true, signatures: { mb1: "Lena\nMakers Fest" } });
    await typeLetter("lena@example.invalid", "See you there.");
    await openSignature();
    const signed = screen.getByRole("textbox", { name: W.signature.label });
    await act(async () => {
      signed.focus();
      signed.textContent = "";
      fireEvent.input(signed);
    });
    await rounds(2);
    expect(screen.getByRole("textbox", { name: W.signature.label })).toBe(signed);
    await act(async () => {
      signed.textContent = "Max";
      fireEvent.input(signed);
    });
    await rounds(2);
    expect(screen.getByRole("textbox", { name: W.signature.label }).textContent).toBe("Max");
    expect(w.now().compose.sig).toEqual({ kind: "edited", text: "Max" });
    /* Written down to nothing and left: the field stays, empty, and the letter goes with no signature. */
    await act(async () => {
      signed.textContent = "";
      fireEvent.input(signed);
    });
    await act(async () => {
      signed.blur();
    });
    await rounds(2);
    expect(screen.getByRole("textbox", { name: W.signature.label }).textContent).toBe("");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.signature.done }));
    });
    expect(screen.queryByRole("textbox", { name: W.signature.label })).toBeNull();
    expect(w.now().compose.sig).toEqual({ kind: "edited", text: "" });
    await openSignature();
    expect(screen.getByRole("textbox", { name: W.signature.label }).textContent).toBe("");
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(10);
    const sent = w.sent.find((m) => m.kind === "mail_send") as { body?: string } | undefined;
    expect(sent?.body).toContain("See you there.");
    expect(sent?.body).not.toContain("Makers Fest");
    expect(sent?.body).not.toContain("Max");
  });

  it("offline, keeps the letter and says it goes once the connection is back", async () => {
    const w = await mountWriting({ view: true });
    await typeLetter("lena@example.invalid", "Written on the train.");
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => false });
    w.offline.on = true;
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(20);
    expect(sendAnnouncements()).toEqual([W.status.offline]);
    expect(richText().getText()).toBe("Written on the train.");
  });
});

/* ---------------------------------------------------------------- files */

const bytes = (n: number, fill: number): Uint8Array<ArrayBuffer> => new Uint8Array(new ArrayBuffer(n)).fill(fill);
const b64 = (u: Uint8Array): string => Buffer.from(u).toString("base64");
const letterRegion = (): HTMLElement => screen.getAllByRole("region", { name: W.letter }).at(-1)!;
/** Files let go over the letter: on its text, inside the letter's one landmark (the sheet that names it). */
async function drop(...files: File[]): Promise<void> {
  await act(async () => {
    fireEvent.drop(within(letterRegion()).getByRole("textbox", { name: W.text }), { dataTransfer: { types: ["Files"], files } });
  });
  await rounds(6);
}
const attached = (w: WritingWorld) => w.now().compose.attachments ?? [];
const sentFiles = (w: WritingWorld): readonly { filename: string; contentBase64: string }[] => {
  const send = w.sent.find((m) => m.kind === "mail_send") as { attachments?: { filename: string; contentBase64: string }[] };
  return send.attachments ?? [];
};

/** An encoder of the case's own: a picture keeps a share of its bytes by level; `gate` holds every encode. */
function encoder(stored: ImageQualityLevel) {
  const state = { level: stored, gate: null as Promise<void> | null };
  const share: Record<ImageQualityLevel, number> = { low: 4, medium: 3, high: 2, original: 1 };
  return {
    state,
    port: {
      level: () => state.level,
      setLevel: (l: ImageQualityLevel) => void (state.level = l),
      compress: async (file: Blob, l: ImageQualityLevel) => {
        if (state.gate) await state.gate;
        if (l === "original" || !file.type.startsWith("image/")) return { blob: file, contentType: file.type };
        const all = new Uint8Array(
          await new Promise<ArrayBuffer>((done) => {
            const reader = new FileReader();
            reader.onload = () => done(reader.result as ArrayBuffer);
            reader.readAsArrayBuffer(file);
          }),
        );
        return { blob: new Blob([all.slice(0, Math.ceil(all.length / share[l]))], { type: file.type }), contentType: file.type };
      },
    },
  };
}

describe("the letter's files", () => {
  it("a dropped file lands on the letter and goes with its one send", async () => {
    const w = await mountWriting({ view: true });
    await typeLetter("lena@example.invalid", "The plan is attached.");
    await drop(new File([bytes(1200, 7)], "plan.pdf", { type: "application/pdf" }));
    expect(attached(w).map((a) => a.filename)).toEqual(["plan.pdf"]);
    expect(screen.getByRole("button", { name: W.files.remove.replace("{filename}", "plan.pdf") })).toBeTruthy();
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(10);
    expect(sends(w)).toBe(1);
    expect(sentFiles(w).map((a) => [a.filename, a.contentBase64])).toEqual([["plan.pdf", b64(bytes(1200, 7))]]);

    await w.unmount();
    resetComposerForTest();
    const scope = "attachment-recovery";
    const open = await mountWriting({ view: true, scope });
    await typeLetter("lena@example.invalid", "The plans are attached.");
    const file = (name: string, fill: number) => new File([bytes(100, fill)], name, { type: "text/plain" });
    await drop(file("plan.txt", 1), file("old.txt", 2), file("notes.txt", 3));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.files.remove.replace("{filename}", "old.txt") }));
    });
    await open.unmount();
    resetComposerForTest();
    const restored = await mountWriting({ view: true, store: open.store, scope });
    await rounds(8);
    expect(richText().getText()).toBe("The plans are attached.");
    expect(screen.getByText("Attach plan.txt, notes.txt again before sending.")).toBeTruthy();
    await drop(file("plan.txt", 1));
    expect(screen.getByText("Attach notes.txt again before sending.")).toBeTruthy();
    await act(async () => goCompose(() => { throw new Error("Write has no composer"); }));
    await rounds(12);
    expect(richText().getText()).toBe("");
    expect(screen.queryByText(/again before sending/)).toBeNull();
    const kept = restored.engine.read().list<ReturnType<typeof letter>>("draft").find((row) => row.body === "The plans are attached.");
    expect(kept).toBeDefined();
    await act(async () => restored.now().openDraft(kept!));
    await rounds(8);
    expect(richText().getText()).toBe("The plans are attached.");
    expect(screen.getByText("Attach notes.txt, plan.txt again before sending.")).toBeTruthy();
    await drop(file("notes.txt", 3));
    await drop(file("plan.txt", 1));
    expect(screen.queryByText(/again before sending/)).toBeNull();
  });

  it("the same file twice stays one file, and says so", async () => {
    const w = await mountWriting({ view: true });
    await drop(new File([bytes(300, 1)], "a.txt", { type: "text/plain" }));
    await drop(new File([bytes(300, 1)], "a.txt", { type: "text/plain" }));
    expect(attached(w)).toHaveLength(1);
    expect(screen.getByText(W.files.twice.replace("{filenames}", "a.txt"))).toBeTruthy();
  });

  it("a file over the ceiling is refused with the ceiling said, and the letter keeps what it had", async () => {
    const w = await mountWriting({ view: true });
    await drop(new File([bytes(100, 2)], "small.txt", { type: "text/plain" }));
    await drop(new File([bytes(COMPOSE_ATTACH_MAX_TOTAL_BYTES, 3)], "huge.bin", { type: "application/octet-stream" }));
    expect(attached(w).map((a) => a.filename)).toEqual(["small.txt"]);
    expect(document.body.textContent).toContain(W.files.refused.replace("{filenames}", "huge.bin").split("{size}")[0]!);
  });

  it("Send waits while a file is still being read, and says which", async () => {
    const enc = encoder("original");
    let release!: () => void;
    enc.state.gate = new Promise((r) => (release = r));
    const w = await mountWriting({ view: true, pictures: enc.port });
    await typeLetter("lena@example.invalid", "A photo follows.");
    await drop(new File([bytes(800, 9)], "photo.jpg", { type: "image/jpeg" }));
    expect(sendButton().disabled).toBe(true);
    expect(document.body.textContent).toContain("Still attaching photo.jpg.");
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(4);
    expect(sends(w)).toBe(0);
    release();
    await rounds(8);
    expect(attached(w).map((a) => a.filename)).toEqual(["photo.jpg"]);
    expect(sendButton().disabled).toBe(false);
  });

  it("a quality move re-encodes the pictures on the letter from the picked bytes: Original gives them back whole", async () => {
    const enc = encoder("high");
    const w = await mountWriting({ view: true, pictures: enc.port });
    const picked = bytes(900, 5);
    await drop(new File([picked], "view.png", { type: "image/png" }));
    expect(attached(w)[0]!.contentBase64).toBe(b64(picked.slice(0, 450)));
    const choose = async (word: string): Promise<void> => {
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: W.files.qualityLabel }));
      });
      await act(async () => {
        fireEvent.click(screen.getByRole("menuitemradio", { name: word }));
      });
      await rounds(8);
    };
    await choose(W.files.level.low);
    expect(attached(w)[0]!.contentBase64).toBe(b64(picked.slice(0, 225)));
    expect(enc.state.level).toBe("low");
    await choose(W.files.level.original);
    expect(attached(w)[0]!.contentBase64).toBe(b64(picked));
    expect(document.body.textContent).not.toContain("Pictures already attached are re-encoded at this quality too, always from the original. Other files are unchanged.");
  });
});

/* ---------------------------------------------------------------- send later, from */

const verb = (name: string): HTMLButtonElement =>
  within(screen.getByRole("toolbar", { name: W.verbs })).getByRole("button", { name }) as HTMLButtonElement;

describe("send later", () => {
  it("a picked time goes as one send carrying that time, and nothing else leaves", async () => {
    const w = await mountWriting({ view: true });
    await typeLetter("lena@example.invalid", "For the morning.");
    await act(async () => {
      fireEvent.click(verb(W.later.verb));
    });
    const morning = screen.getByRole("menuitem", { name: /^(This|Tomorrow) morning/ });
    await act(async () => {
      fireEvent.click(morning);
    });
    await rounds(10);
    const out = w.sent.filter((m) => m.kind === "mail_send") as { sendAt?: string }[];
    expect(out).toHaveLength(1);
    expect(Date.parse(out[0]!.sendAt ?? "")).toBeGreaterThan(Date.now() + 60_000);
    expect(w.sent.filter((m) => m.kind !== "mail_send" && m.kind !== "draft_save")).toEqual([]);
  });

  it("with the card open, Mod+Enter schedules the time it holds and nothing goes now; 2 takes tomorrow morning", async () => {
    const noon = new Date("2026-11-20T12:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"], now: noon });
    setFormatWords({ locale: () => "en", zone: () => "UTC", translatorOf: () => null });
    onTestFinished(() => {
      vi.useRealTimers();
      setFormatWords(null);
    });
    const w = await mountWriting({ view: true });
    await typeLetter("lena@example.invalid", "For the morning.");
    await act(async () => {
      fireEvent.click(verb(W.later.verb));
    });
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("menuitem", { name: new RegExp(W.later.pick) }), { key: "4" });
    });
    const back = screen.getByRole("button", { name: W.later.back });
    await act(async () => {
      back.focus();
      fireEvent.keyDown(back, { key: "2" });
    });
    await rounds(10);
    expect(sends(w)).toBe(0);
    expect(screen.getByRole("button", { name: W.later.day }).textContent).toBe("Fri 20 Nov");
    const time = screen.getByLabelText<HTMLInputElement>(W.later.time);
    const held = `2026-11-20T${time.value}:00.000Z`;
    expect(sends(w)).toBe(0);
    await act(async () => {
      time.focus();
      fireEvent.keyDown(time, { key: "Enter", ctrlKey: true });
    });
    await rounds(10);
    const first = w.sent.filter((m) => m.kind === "mail_send") as { sendAt?: string }[];
    expect(first).toHaveLength(1);
    expect(first[0]!.sendAt).toBe(held);
    expect(Date.parse(first[0]!.sendAt ?? "")).toBeGreaterThan(Date.now() + 60_000);

    const mornings = [
      [noon, /^Tomorrow morning/, "2026-11-21T09:00:00.000Z"],
      [new Date("2026-11-20T01:23:00.000Z"), /^This morning/, "2026-11-20T09:00:00.000Z"],
    ] as const;
    for (const [now, name, sendAt] of mornings) {
      await unmountWritings();
      vi.setSystemTime(now);
      const again = await mountWriting({ view: true });
      await typeLetter("lena@example.invalid", "For the morning.");
      await act(async () => {
        fireEvent.click(verb(W.later.verb));
      });
      expect(sends(again)).toBe(0);
      await act(async () => {
        fireEvent.keyDown(screen.getByRole("menuitem", { name }), { key: "2" });
      });
      await rounds(10);
      const out = again.sent.filter((m) => m.kind === "mail_send") as { sendAt?: string }[];
      expect(out).toHaveLength(1);
      expect(out[0]!.sendAt).toBe(sendAt);
      expect(Date.parse(sendAt)).toBeGreaterThan(Date.now());
    }
  });

  it("a day picked by its name and a time typed go as one send at that instant, and only when confirmed", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(Date.UTC(2026, 10, 10, 12)) });
    setFormatWords({ locale: () => "en", zone: () => "Europe/Zurich", translatorOf: () => null });
    onTestFinished(() => {
      vi.useRealTimers();
      setFormatWords(null);
    });
    const w = await mountWriting({ view: true });
    await typeLetter("lena@example.invalid", "For Friday.");
    await act(async () => {
      fireEvent.click(verb(W.later.verb));
    });
    const card = screen.getByRole("dialog", { name: W.later.title });
    expect(card.textContent).toContain("Zurich time");
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("menuitem", { name: new RegExp(W.later.pick) }), { key: "4" });
    });
    const day = screen.getByRole("button", { name: W.later.day });
    expect(document.activeElement).toBe(day);
    const time = screen.getByRole<HTMLInputElement>("textbox", { name: W.later.time });
    const confirm = screen.getByRole<HTMLButtonElement>("button", { name: W.later.confirm });
    const held = time.value;
    pickDay(card, "2026-11-13");
    expect(day.textContent).toBe("Fri 13 Nov");
    expect(time.value).toBe(held);
    const type = (value: string) => act(async () => {
      fireEvent.change(time, { target: { value } });
    });
    await type("25:00");
    expect(confirm.disabled).toBe(true);
    await act(async () => {
      fireEvent.keyDown(time, { key: "Enter", ctrlKey: true });
      fireEvent.blur(time);
    });
    expect(time.value).toBe("25:00");
    expect(time.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(time.getAttribute("aria-describedby")!)?.textContent).toBe("Type a time like 14:30.");
    await type("8");
    await act(async () => {
      fireEvent.blur(time);
    });
    expect(time.value).toBe("08:00");
    expect(day.textContent).toBe("Fri 13 Nov");
    await act(async () => {
      fireEvent.keyDown(time, { key: "Enter" });
    });
    await rounds(6);
    expect(sends(w)).toBe(0);
    await act(async () => {
      fireEvent.click(confirm);
    });
    await rounds(10);
    const out = w.sent.filter((m) => m.kind === "mail_send") as { sendAt?: string }[];
    expect(out.map((m) => m.sendAt)).toEqual([new Date(Date.UTC(2026, 10, 13, 7)).toISOString()]);
  });

  it("with the card open, Mod+Enter from the letter's text sends nothing now", async () => {
    const w = await mountWriting({ view: true });
    await typeLetter("lena@example.invalid", "For the morning.");
    await act(async () => {
      fireEvent.click(verb(W.later.verb));
    });
    const text = screen.getByRole("textbox", { name: W.text });
    await act(async () => {
      text.focus();
      fireEvent.keyDown(text, { key: "Enter", ctrlKey: true });
    });
    await rounds(10);
    expect(sends(w)).toBe(0);
    const custom = () => screen.getByRole("menuitem", { name: new RegExp(W.later.pick) });
    await act(async () => {
      fireEvent.keyDown(custom(), { key: "Enter", ctrlKey: true });
    });
    await rounds(10);
    expect(sends(w)).toBe(0);
    expect(custom()).toBeTruthy();
    expect(richText().getText()).toBe("For the morning.");
  });

  it("a time under the floor is refused in words before the wire", async () => {
    const opened = new Date("2026-11-20T12:00:15.000Z");
    vi.useFakeTimers({ toFake: ["Date"], now: opened });
    setFormatWords({ locale: () => "en", zone: () => "UTC", translatorOf: () => null });
    onTestFinished(() => {
      vi.useRealTimers();
      setFormatWords(null);
    });
    const w = await mountWriting({ view: true });
    await typeLetter("lena@example.invalid", "Too late for this.");
    await act(async () => {
      fireEvent.click(verb(W.later.verb));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(W.later.pick) }));
    });
    const time = screen.getByLabelText<HTMLInputElement>(W.later.time);
    const confirm = screen.getByRole<HTMLButtonElement>("button", { name: W.later.confirm });
    /* A day before this one is not offered; an hour that has passed is refused in words. */
    expect(dayIn(screen.getByRole("dialog"), "2026-11-19").disabled).toBe(true);
    await act(async () => {
      fireEvent.change(time, { target: { value: "09:00" } });
    });
    expect(document.body.textContent).toContain(W.later.past);
    expect(confirm.disabled).toBe(true);
    await act(async () => {
      fireEvent.click(confirm);
    });
    await rounds(6);
    expect(sends(w)).toBe(0);

    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: opened });
    const enter = (value: string) => act(async () => {
      fireEvent.change(time, { target: { value } });
    });
    await enter("12:02");
    expect(confirm.disabled).toBe(true);
    expect(screen.getByText("Earliest send time is 12:04.")).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_000);
    });
    expect(screen.getByText("Earliest send time is 12:04.")).toBeTruthy();
    await enter("12:04");
    expect(confirm.disabled).toBe(false);
    await enter("12:02");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(confirm.disabled).toBe(true);
    expect(screen.getByText(W.later.past)).toBeTruthy();
    expect(screen.queryByText("Earliest send time is 12:04.")).toBeNull();
    expect(sends(w)).toBe(0);
  });
});

describe("from", () => {
  it("one address is said as words; with two, the one picked is the one the send goes from", async () => {
    await mountWriting({ view: true });
    expect(screen.queryByRole("button", { name: /choose another address/ })).toBeNull();
    expect(document.body.textContent).toContain("me@example.invalid");
    await unmountWritings();
    const w = await mountWriting({ view: true, secondMailbox: true });
    await typeLetter("lena@example.invalid", "From the other address.");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /choose another address/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitemradio", { name: "me2@example.invalid" }));
    });
    await rounds(4);
    expect(w.now().compose.fromMailboxId).toBe("mb2");
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(10);
    const out = w.sent.find((m) => m.kind === "mail_send") as { mailboxId?: string };
    expect(out.mailboxId).toBe("mb2");
  });
});

describe("a send nobody can confirm", () => {
  it("survives a remount with Send locked and its two answers, and is no word of another account's letter", async () => {
    const row = letter("d-a", "Plans for Friday", "Shall we meet at noon?");
    const a = await mountWriting({ view: true, drafts: [row] });
    await act(async () => a.now().openDraft(row));
    await rounds(6);
    Object.assign(a.refuseSend, { on: true, unverified: true });
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(30);
    expect(sendButton().disabled).toBe(true);
    expect(screen.getByRole("button", { name: W.held.sendAgain })).toBeTruthy();
    await a.unmount();

    const again = await mountWriting({ view: true, store: a.store });
    await rounds(10);
    expect(sendButton().disabled).toBe(true);
    expect(screen.getByRole("button", { name: W.held.itWasSent })).toBeTruthy();
    expect(sends(again)).toBe(0);
    await again.unmount();

    /* Signed in as another account: its own mirror, the same browser. */
    const b = await mountWriting({ view: true, scope: "acc-2" });
    await rounds(10);
    expect(document.body.textContent).not.toContain("Plans for Friday");
    expect(document.body.textContent).not.toContain("Shall we meet at noon?");
    expect(richText().getText()).toBe("");
    expect(screen.queryByRole("button", { name: W.held.sendAgain })).toBeNull();
    expect(readComposeDraft("acc-2")?.body ?? "").toBe("");
    expect(readComposeDraft("acc-2")?.subject ?? "").toBe("");
    expect(sends(b)).toBe(0);
  });
});

/**
 * A drafter: each purchase answers a draft of its own ("first draft", ...); `gate` holds the next answer. Like the
 * server, each purchase writes a row of its own (`rows`, while not discarded).
 */
function drafter(fromText: "door" | "none" = "door") {
  const asked: { key: string; body: unknown }[] = [];
  const state = { gate: null as Promise<void> | null };
  const rows = new Set<string>();
  let n = 0;
  const names = ["first draft", "second draft", "third draft"];
  const buy = async (): Promise<{ draftId: string }> => {
    n += 1;
    const mine = n;
    if (state.gate) await state.gate;
    rows.add(`d-${mine}`);
    return { draftId: `d-${mine}` };
  };
  const wire: DraftReplyWire = {
    configured: () => true,
    discard: async (draftId) => rows.delete(draftId),
    create: async (_id, key) => {
      asked.push({ key, body: "reply" });
      return buy();
    },
    read: async (draftId) => ({ body: names[Number(draftId.slice(2)) - 1] ?? "?", html: null }),
    fromText:
      fromText === "none"
        ? "none"
        : async (body, key) => {
            asked.push({ key, body });
            return buy();
          },
  };
  return { wire, asked, state, rows };
}
const letterText = (): string => richText().getText();
const control = (label: string): HTMLButtonElement => screen.getByRole("button", { name: label }) as HTMLButtonElement;

describe("draft from your text, on a new letter", () => {
  it("a reply opened as a letter keeps its deleted quote deleted under a draft", async () => {
    // Its original is not on this device, so the saved reply opens in the letter's own window.
    const row = { ...letter("d-off", "Re: Topic", "noon ok"), inReplyToMessageId: "off",
      html: '<p>noon ok</p><blockquote data-quoted-history="edited"></blockquote>' };
    const w = await mountWriting({ view: true, draftWire: drafter().wire, metered: true, messages: [message("m2")], drafts: [row] });
    await act(async () => w.now().openDraft(row as never));
    await rounds(8);
    await act(async () => { fireEvent.click(control(W.draft.fromText)); });
    await rounds(8);
    expect(w.now().compose.body).toBe("first draft");
    expect(w.now().compose.html).toBe('<p>first draft</p><blockquote data-quoted-history="edited"></blockquote>');
  });

  it("stands quiet until words are written: a press with none says so and asks nothing", async () => {
    const d = drafter();
    await mountWriting({ view: true, draftWire: d.wire, metered: true });
    expect(document.body.textContent).not.toContain("15 credits");
    expect(control(W.draft.letterVerb).getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      fireEvent.click(control(W.draft.letterVerb));
    });
    await rounds(4);
    expect(document.body.textContent).toContain(W.draft.nothingYet);
    expect(d.asked).toEqual([]);
    await typeLetter("lena@example.invalid", "noon ok");
    expect(document.body.textContent).not.toContain(W.draft.nothingYet);
    expect(control(W.draft.fromText).getAttribute("aria-disabled")).toBeNull();
    expect(control(W.draft.fromText).getAttribute("data-tip")).toContain("15");
    expect(document.body.textContent).toContain("15 credits");
    expect(d.asked).toEqual([]);
  });

  it("one press drafts it from the words, the address and the subject, once however often pressed while it runs", async () => {
    const d = drafter();
    const w = await mountWriting({ view: true, draftWire: d.wire, metered: true });
    await typeLetter("lena@example.invalid", "noon ok");
    let release = (): void => undefined;
    d.state.gate = new Promise((r) => (release = r));
    await act(async () => {
      fireEvent.click(control(W.draft.fromText));
      fireEvent.click(control(W.draft.fromText));
    });
    await rounds(4);
    await act(async () => {
      fireEvent.click(control(W.draft.running));
    });
    await act(async () => release());
    await rounds(10);
    expect(d.asked.map((a) => a.body)).toEqual([{ text: "noon ok", mailboxId: "mb1", subject: "Friday", proposalOnly: true }]);
    expect(letterText()).toBe("first draft");
    expect(readComposeDraft("acc-1").aiDraft).toBe(true);
    /* The person's words one tab away; the send carries the text on screen, once. */
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.draft.yours }));
    });
    await rounds(4);
    expect(letterText()).toBe("noon ok");
    expect(readComposeDraft("acc-1").aiDraft).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.draft.draft }));
    });
    await rounds(4);
    expect(letterText()).toBe("first draft");
    expect(readComposeDraft("acc-1").aiDraft).toBe(true);
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(10);
    const sent = w.sent.filter((m) => m.kind === "mail_send") as unknown as { body: string }[];
    expect(sent.map((m) => m.body)).toEqual(["first draft"]);
  });

  it("Draft again is a new purchase under a new key, made of the person's words and never the model's", async () => {
    const d = drafter();
    await mountWriting({ view: true, draftWire: d.wire, metered: true });
    await typeLetter("lena@example.invalid", "noon ok");
    await act(async () => {
      fireEvent.click(control(W.draft.fromText));
    });
    await rounds(10);
    await act(async () => {
      fireEvent.click(control(W.draft.again));
    });
    await rounds(10);
    expect(d.asked.map((a) => a.body)).toEqual([
      { text: "noon ok", mailboxId: "mb1", subject: "Friday", proposalOnly: true },
      { text: "noon ok", mailboxId: "mb1", subject: "Friday", proposalOnly: true },
    ]);
    expect(new Set(d.asked.map((a) => a.key)).size).toBe(2);
    expect(letterText()).toBe("second draft");
  });

  it("three drafts of one letter stay one draft: no purchase leaves a row of its own, and Discard leaves none", async () => {
    const d = drafter();
    const w = await mountWriting({ view: true, draftWire: d.wire, metered: true });
    await typeLetter("lena@example.invalid", "noon ok");
    await act(async () => {
      fireEvent.click(control(W.draft.fromText));
    });
    await rounds(10);
    for (let i = 0; i < 2; i += 1) {
      await act(async () => {
        fireEvent.click(control(W.draft.again));
      });
      await rounds(10);
    }
    /* The pause writes the letter into its own row: the one draft Drafts lists. */
    await act(async () => new Promise((r) => setTimeout(r, 2_300)));
    await rounds(8);
    const listed = (): string[] =>
      w.engine.read().list<{ id: string; status: string }>("draft").filter((x) => x.status === "draft").map((x) => x.id);
    const written = { text: letterText(), purchases: d.asked.length, left: [...d.rows], listed: listed().length };
    /* Undo of the drafts: the person's own words, one tab away. */
    await act(async () => {
      fireEvent.click(control(W.draft.yours));
    });
    await rounds(4);
    const yours = letterText();
    await act(async () => {
      fireEvent.click(within(screen.getByRole("toolbar", { name: W.verbs })).getByRole("button", { name: W.discard }));
    });
    await act(async () => new Promise((r) => setTimeout(r, UNDO_MS + 300)));
    await rounds(10);
    expect({ written, yours, left: [...d.rows], listed: listed() }).toEqual({
      written: { text: "third draft", purchases: 3, left: [], listed: 1 },
      yours: "noon ok",
      left: [],
      listed: [],
    });
  }, 20_000);

  it("where the host has no door for it, or hands no draft wire, no draft control is drawn and nothing is asked", async () => {
    const d = drafter("none");
    const w = await mountWriting({ view: true, draftWire: d.wire, metered: true });
    await typeLetter("lena@example.invalid", "noon ok");
    expect(screen.queryByRole("button", { name: W.draft.fromText })).toBeNull();
    expect(screen.queryByRole("button", { name: W.draft.letterVerb })).toBeNull();
    await w.unmount();
    await mountWriting({ view: true });
    await typeLetter("lena@example.invalid", "noon ok");
    expect(screen.queryByRole("button", { name: W.draft.fromText })).toBeNull();
    expect(d.asked).toEqual([]);
  });

  it("a delayed quote restore belongs to the draft it started in", async () => {
    const make = (id: string, parent: string, note: string, quote: string) => ({
      ...letter(id, "Fwd: Topic", note + "\n" + quote), forwardOfMessageId: parent,
      html: `<p>${note}</p><blockquote data-quoted-history="edited"><p>${quote}</p></blockquote>`,
    });
    const first = make("first", "one", "First note", "First edited quote");
    const second = make("second", "two", "Second note", "Second edited quote");
    const w = await mountWriting({ view: true, drafts: [first, second], messages: [message("one"), message("two")] });
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const hydrate = w.engine.hydrateBodies.bind(w.engine);
    w.engine.hydrateBodies = async (ids, options) => {
      if (ids.includes("one")) await pending;
      return hydrate(ids, options);
    };
    await act(async () => w.now().openDraft(first));
    // Collapsed, the quoted history is one named control; its own Edit stands once it is shown.
    fireEvent.click(await screen.findByRole("button", { name: W.history.show }));
    fireEvent.click(await screen.findByRole("button", { name: W.history.edit }));
    fireEvent.click(await screen.findByRole("button", { name: W.history.restore }));
    await act(async () => w.now().openDraft(second));
    await act(async () => { finish(); await pending; });
    expect(w.now().compose.html).toBe(second.html);
    expect(await screen.findByText("Second note")).toBeTruthy();
    if (!screen.queryByRole("button", { name: W.history.restore })) {
      fireEvent.click(await screen.findByRole("button", { name: W.history.show }));
    }
    expect(await screen.findByText("Second edited quote")).toBeTruthy();
    await w.unmount();
    const reopened = await mountWriting({ view: true, drafts: [first, second], messages: [message("two")] });
    await act(async () => reopened.now().openDraft(second));
    fireEvent.click(await screen.findByRole("button", { name: W.history.show }));
    expect(await screen.findByText("Second edited quote")).toBeTruthy();
  });

  it("a forward opened from Drafts offers no draft: with words written no control is drawn and nothing is asked", async () => {
    const d = drafter();
    const forward = Object.assign(letter("d-fwd", "Fwd: Subject m1", ""), { forwardOfMessageId: "m1" });
    const w = await mountWriting({ view: true, draftWire: d.wire, metered: true, messages: [message("m1")], drafts: [forward] });
    await act(async () => w.now().openDraft(forward));
    await rounds(8);
    await act(async () => {
      writeText("Have a look at this.");
    });
    await rounds(2);
    const offered =
      screen.queryByRole("button", { name: W.draft.fromText }) ?? screen.queryByRole("button", { name: W.draft.letterVerb });
    if (offered !== null) {
      await act(async () => {
        fireEvent.click(offered);
      });
      await rounds(6);
    }
    expect({ forward: w.now().compose.forwardOf, offered: offered !== null, asked: d.asked }).toEqual({
      forward: "m1",
      offered: false,
      asked: [],
    });
  });

  it("a discarded letter lets its own text go; its Undo puts it back one tab away", async () => {
    const d = drafter();
    const w = await mountWriting({ view: true, draftWire: d.wire, metered: true });
    await typeLetter("lena@example.invalid", "noon ok");
    await act(async () => {
      fireEvent.click(control(W.draft.fromText));
    });
    await rounds(10);
    await act(async () => {
      fireEvent.click(within(screen.getByRole("toolbar", { name: W.verbs })).getByRole("button", { name: W.discard }));
    });
    await rounds(10);
    const said = w.reports.find((r) => r.message === en.compose.toastDiscard);
    await act(async () => said!.options!.onAction!());
    await rounds(10);
    expect(letterText()).toBe("first draft");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.draft.yours }));
    });
    await rounds(4);
    expect(letterText()).toBe("noon ok");
  });

  it("a draft still out when another draft is opened into the composer leaves that draft's words as they are", async () => {
    const d = drafter();
    const other = letter("d-b", "Budget", "B's own words stay.");
    const w = await mountWriting({ view: true, draftWire: d.wire, metered: true, drafts: [other] });
    await typeLetter("lena@example.invalid", "noon ok");
    let release = (): void => undefined;
    d.state.gate = new Promise((r) => (release = r));
    await act(async () => {
      fireEvent.click(control(W.draft.fromText));
    });
    await rounds(4);
    await act(async () => w.now().openDraft(other));
    await rounds(20);
    const opened = { text: letterText(), subject: w.now().compose.subject };
    await act(async () => release());
    await rounds(12);
    expect({
      opened,
      asked: d.asked.map((a) => a.body),
      after: letterText(),
      buffer: readComposeDraft("acc-1")?.body ?? null,
      tabs: screen.queryByRole("button", { name: W.draft.yours }) !== null,
    }).toEqual({
      opened: { text: "B's own words stay.", subject: "Budget" },
      asked: [{ text: "noon ok", mailboxId: "mb1", subject: "Friday", proposalOnly: true }],
      after: "B's own words stay.",
      buffer: "B's own words stay.",
      tabs: false,
    });

    // A proposal that finishes after Send belongs to the letter that already went.
    await w.unmount();
    const answer = Promise.withResolvers<void>();
    const park = vi.fn(async () => undefined);
    const sent = await mountWriting({
      view: true, scope: "proposal-after-send",
      draftWire: {
        ...d.wire,
        fromText: async () => {
          await answer.promise;
          return {
            proposal: { mailboxId: "mb1", subject: "Friday", body: "Late draft", html: null, rationale: "From notes" },
            park,
          };
        },
      },
    });
    await typeLetter("lena@example.invalid", "Send the working text.");
    await act(async () => { fireEvent.click(control(W.draft.fromText)); });
    await rounds(4);
    expect(control(W.draft.running)).toBeTruthy();
    await act(async () => { fireEvent.click(sendButton()); });
    await rounds(180);
    expect(sends(sent)).toBe(1);
    expect(sent.now().compose.body).toBe("");
    await act(async () => { answer.resolve(); });
    await rounds(12);
    expect(park).not.toHaveBeenCalled();
    expect(sent.now().compose.body).toBe("");
  });

  it("a draft that landed over one letter offers no tabs over another letter opened into the composer", async () => {
    const d = drafter();
    const other = letter("d-b", "Budget", "B's own words stay.");
    const w = await mountWriting({ view: true, draftWire: d.wire, metered: true, drafts: [other] });
    await typeLetter("lena@example.invalid", "noon ok");
    await act(async () => {
      fireEvent.click(control(W.draft.fromText));
    });
    await rounds(10);
    const landed = letterText();
    await act(async () => w.now().openDraft(other));
    await rounds(20);
    const opened = letterText();
    const tabs = screen.queryByRole("button", { name: W.draft.yours }) !== null;
    if (tabs) {
      await act(async () => {
        fireEvent.click(control(W.draft.yours));
      });
      await rounds(4);
    }
    expect({ landed, opened, tabs, after: letterText() }).toEqual({
      landed: "first draft",
      opened: "B's own words stay.",
      tabs: false,
      after: "B's own words stay.",
    });
  });

  it("a letter discarded while its draft is out gets nothing written back; with Undo before the answer the draft lands in it", async () => {
    const discard = async (d: ReturnType<typeof drafter>): Promise<() => void> => {
      await typeLetter("lena@example.invalid", "noon ok");
      let release = (): void => undefined;
      d.state.gate = new Promise((r) => (release = r));
      await act(async () => {
        fireEvent.click(control(W.draft.fromText));
      });
      await act(async () => {
        fireEvent.click(within(screen.getByRole("toolbar", { name: W.verbs })).getByRole("button", { name: W.discard }));
      });
      await rounds(10);
      return release;
    };
    /* Discarded, and the answer comes: no letter and no buffer take it; the next letter says where it is. */
    const first = drafter();
    await mountWriting({ view: true, draftWire: first.wire, metered: true });
    const answer = await discard(first);
    await act(async () => answer());
    await rounds(12);
    const discarded = {
      text: letterText(),
      buffer: readComposeDraft("acc-1")?.body ?? "",
      tabs: screen.queryByRole("button", { name: W.draft.yours }) !== null,
      said: document.body.textContent?.includes(en.draftReply.letterLeft) === true,
      /* No letter took it: its row stays in Drafts, where the sentence says it is. */
      kept: [...first.rows],
    };
    await unmountWritings();
    resetComposerForTest();
    window.localStorage.clear();
    /* Discarded, then its Undo before the answer: the draft lands in the letter put back, its words one tab away. */
    const second = drafter();
    const back = await mountWriting({ view: true, draftWire: second.wire, metered: true });
    const later = await discard(second);
    const said = back.reports.find((r) => r.message === en.compose.toastDiscard);
    await act(async () => said!.options!.onAction!());
    await rounds(10);
    const undone = letterText();
    await act(async () => later());
    await rounds(12);
    const landed = letterText();
    const yours = screen.queryByRole("button", { name: W.draft.yours }) !== null;
    if (yours) {
      await act(async () => {
        fireEvent.click(control(W.draft.yours));
      });
      await rounds(4);
    }
    expect({ discarded, undone, landed, yours, own: letterText() }).toEqual({
      discarded: { text: "", buffer: "", tabs: false, said: true, kept: ["d-1"] },
      undone: "noon ok",
      landed: "first draft",
      yours: true,
      own: "noon ok",
    });
  });

  it("the letter's own row opened again from Drafts is the same letter: its draft stays, Your text one tab away", async () => {
    const d = drafter();
    const own = letter("d-a", "Friday", "noon ok");
    const w = await mountWriting({ view: true, draftWire: d.wire, metered: true, drafts: [own] });
    await act(async () => w.now().openDraft(own));
    await rounds(8);
    await act(async () => {
      fireEvent.click(control(W.draft.fromText));
    });
    await rounds(10);
    /* The pause writes the drafted words into the letter's own row; the list hands that row. */
    await act(async () => new Promise((r) => setTimeout(r, 2_300)));
    await rounds(8);
    const row = w.engine.read().get<typeof own>("draft", "d-a");
    await act(async () => w.now().openDraft(row!));
    await rounds(20);
    const shown = letterText();
    const yours = screen.queryByRole("button", { name: W.draft.yours }) !== null;
    if (yours) {
      await act(async () => {
        fireEvent.click(control(W.draft.yours));
      });
      await rounds(4);
    }
    expect({ row: row?.body, shown, yours, own: letterText() }).toEqual({
      row: "first draft",
      shown: "first draft",
      yours: true,
      own: "noon ok",
    });
    await act(async () => { writeText("noon on Friday"); });
    await w.unmount();
    resetComposerForTest();
    const reopened = await mountWriting({ view: true, draftWire: d.wire, store: w.store });
    await rounds(8);
    expect(letterText()).toBe("noon on Friday");
    await act(async () => { fireEvent.click(control(W.draft.draft)); });
    expect(letterText()).toBe("first draft");
    await act(async () => { writeText("edited draft"); });
    await reopened.unmount();
    resetComposerForTest();
    const restored = await mountWriting({ view: true, draftWire: d.wire, store: w.store });
    await rounds(8);
    expect(letterText()).toBe("edited draft");
    await act(async () => { fireEvent.click(control(W.draft.yours)); });
    expect(letterText()).toBe("noon on Friday");
    await act(async () => { fireEvent.click(control(W.draft.draft)); });
    await act(async () => goCompose(() => { throw new Error("Write has no composer"); }));
    await rounds(12);
    expect(letterText()).toBe("");
    expect(screen.queryByRole("button", { name: W.draft.yours })).toBeNull();
    const kept = restored.engine.read().get<typeof own>("draft", own.id);
    expect(kept?.body).toBe("edited draft");
    await act(async () => restored.now().openDraft(kept!));
    await rounds(8);
    expect(letterText()).toBe("edited draft");
    await act(async () => { fireEvent.click(control(W.draft.yours)); });
    expect(letterText()).toBe("noon on Friday");
    expect(d.asked).toHaveLength(1);
  });
});

/**
 * A letter the server refused and that is opened again from Drafts carries its signature once: the
 * press sealed the signature into the row's words and the route's own save wrote them before the
 * refusal, so the row comes back holding them — and the note the refusal left, which knows the
 * version it pressed, has them taken off again at the opening. The block is offered as always.
 */
describe("a letter the server refused", () => {
  const SEALED = "See you there.\n\nLena\nMakers Fest";
  const SEAL_HTML = "<p><strong>Lena</strong><br>Makers Fest</p>";
  const rowOf = (body: string, more: Partial<EngineDraft> = {}): EngineDraft => ({
    ...letter("d-refused", "Friday", body),
    contentRevision: "the words as written",
    ...more,
  });
  /** The route's own save: the row takes the press's words — signature included — at a new version. */
  const pressSaved = async (w: WritingWorld, id: string, body: string, html: string | null): Promise<void> => {
    await act(async () => {
      await w.store.applyChanges([{
        type: "draft", op: "update", id, seq: 1000, updatedAt: "2026-09-27T09:00:00.000Z",
        entity: { ...letter(id, "Friday", body), html, contentRevision: "the words as pressed" },
      }] as never);
    });
    await rounds(4);
  };
  const lastSend = (w: WritingWorld): { body?: string; html?: string | null } | undefined =>
    [...w.sent].reverse().find((m) => m.kind === "mail_send") as { body?: string; html?: string | null } | undefined;

  it("opened from Drafts, sent again: one signature in the text part and one in the html part", async () => {
    const row = rowOf("See you there.", { html: "<p>See you there.</p>" });
    const options = {
      view: true,
      signatures: { mb1: "Lena\nMakers Fest" },
      signaturesHtml: { mb1: SEAL_HTML },
    };
    const first = await mountWriting({ ...options, drafts: [row] });
    await act(async () => first.now().openDraft(row));
    await rounds(6);
    Object.assign(first.refuseSend, { on: true, code: "mailbox_disabled" });
    await act(async () => { fireEvent.click(sendButton()); });
    await rounds(10);
    // The press sealed the signature into the words it sent.
    expect(lastSend(first)?.body).toBe(SEALED);
    expect(lastSend(first)?.html).toBe(`<p>See you there.</p>${SEAL_HTML}`);
    await pressSaved(first, row.id, SEALED, `<p>See you there.</p>${SEAL_HTML}`);
    await first.unmount();
    /* A new window over the same account, as a restart after the sync brings the row back: the
       standing note reviews the row's new words, and its version is theirs now. The compose's
       memory of the message it held goes with the old window, as a restart's would. */
    clearComposeDraft("acc-1");
    const w = await mountWriting({ ...options, store: first.store });
    const pressed = w.engine.read().get<EngineDraft>("draft", row.id);
    expect(pressed?.body).toBe(SEALED);
    await act(async () => w.now().openDraft(pressed!));
    await rounds(6);
    // The words stand as they stood before the press, and the block is offered under them.
    expect(letterText()).toBe("See you there.");
    await openSignature();
    expect((screen.getByRole("textbox", { name: W.signature.label }) as HTMLElement).textContent)
      .toBe("Lena\nMakers Fest");
    await act(async () => { fireEvent.click(sendButton()); });
    await rounds(10);
    expect(lastSend(w)?.body).toBe(SEALED);
    expect(lastSend(w)?.html).toBe(`<p>See you there.</p>${SEAL_HTML}`);
  });

  it("opened, all words replaced, sent: one signature", async () => {
    const row = rowOf("See you there.", { html: "<p>See you there.</p>" });
    const w = await mountWriting({
      view: true,
      signatures: { mb1: "Lena\nMakers Fest" },
      signaturesHtml: { mb1: SEAL_HTML },
      drafts: [row],
    });
    await act(async () => w.now().openDraft(row));
    await rounds(6);
    Object.assign(w.refuseSend, { on: true, code: "mailbox_disabled" });
    await act(async () => { fireEvent.click(sendButton()); });
    await rounds(10);
    await pressSaved(w, row.id, SEALED, `<p>See you there.</p>${SEAL_HTML}`);
    await act(async () => w.now().openDraft(w.engine.read().get<EngineDraft>("draft", row.id)!));
    await rounds(6);
    await act(async () => { writeText("Corrected proposal."); });
    w.refuseSend.on = false;
    await act(async () => { fireEvent.click(sendButton()); });
    await rounds(10);
    const again = lastSend(w);
    expect(again?.body).toBe("Corrected proposal.\n\nLena\nMakers Fest");
    expect(again?.html?.split("Makers Fest")).toHaveLength(2);
  });

  it("opened, another sender chosen: that sender's signature, once, and not the first one's", async () => {
    const row = rowOf("See you there.", { html: "<p>See you there.</p>" });
    const options = {
      view: true,
      secondMailbox: true,
      signatures: { mb1: "Lena\nMakers Fest", mb2: "Second Company" },
      signaturesHtml: { mb1: SEAL_HTML },
    };
    const first = await mountWriting({ ...options, drafts: [row] });
    await act(async () => first.now().openDraft(row));
    await rounds(6);
    Object.assign(first.refuseSend, { on: true, code: "mailbox_disabled" });
    await act(async () => { fireEvent.click(sendButton()); });
    await rounds(10);
    await pressSaved(first, row.id, SEALED, `<p>See you there.</p>${SEAL_HTML}`);
    await first.unmount();
    // A new window over the same account: the note reviews the row's pressed words as its own.
    clearComposeDraft("acc-1");
    const w = await mountWriting({ ...options, store: first.store });
    await act(async () => w.now().openDraft(w.engine.read().get<EngineDraft>("draft", row.id)!));
    await rounds(6);
    expect(letterText()).toBe("See you there.");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /choose another address/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitemradio", { name: "me2@example.invalid" }));
    });
    await rounds(4);
    expect(w.now().compose.fromMailboxId).toBe("mb2");
    await act(async () => { fireEvent.click(sendButton()); });
    await rounds(10);
    const again = lastSend(w);
    expect(again?.body).toBe("See you there.\n\nSecond Company");
    expect(again?.body).not.toContain("Makers Fest");
  });

  it.each([
    ["a signature stored since the press", "Please assign to\n\nLena", "", undefined],
    ["words another device wrote since", "Original.", "Lena", "New project lead\n\nLena"],
    ["the row as it was before the press", "Please assign to\n\nLena", "Lena", null],
  ] as const)("keeps a name the person typed, though it reads like the signature: %s", async (_, typed, stored, after) => {
    const row = rowOf(typed);
    const setup = { view: true, secondMailbox: true, messages: [message("m1")] };
    const first = await mountWriting({ ...setup, drafts: [row], signatures: { mb1: stored, mb2: "Second Company" } });
    await act(async () => { await first.engine.start(); });
    await act(async () => { first.now().openDraft(row); });
    await rounds(6);
    Object.assign(first.refuseSend, { on: true, code: "mailbox_disabled" });
    await act(async () => { fireEvent.click(sendButton()); });
    await rounds(16);
    // What the row holds when it is opened again: the pressed words, another device's, or still the old ones.
    if (after !== null) await pressSaved(first, row.id, after ?? lastSend(first)!.body!, null);
    await first.unmount();
    clearComposeDraft("acc-1");

    const again = await mountWriting({ ...setup, store: first.store, signatures: { mb1: "Lena", mb2: "Second Company" } });
    await act(async () => { await again.engine.start(); });
    await rounds(4);
    await act(async () => { again.now().openDraft(again.engine.read().get<EngineDraft>("draft", row.id)!); });
    await rounds(6);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /choose another address/ })); });
    await act(async () => { fireEvent.click(screen.getByRole("menuitemradio", { name: "me2@example.invalid" })); });
    await rounds(4);
    await act(async () => { fireEvent.click(sendButton()); });
    await rounds(16);
    expect(lastSend(again)!.body).toBe(`${after ?? typed}\n\nSecond Company`);
  });

  it("an ordinary draft whose last paragraph is the signature's name: words untouched, block offered", async () => {
    const row = rowOf("The plan.\n\nLena");
    const w = await mountWriting({ view: true, signatures: { mb1: "Lena" }, drafts: [row] });
    await act(async () => w.now().openDraft(row));
    await rounds(6);
    // Nothing was refused here: the same words in the row are the person's own, and stay.
    expect(letterText()).toBe("The plan.\n\nLena");
    await openSignature();
    expect((screen.getByRole("textbox", { name: W.signature.label }) as HTMLElement).textContent).toBe("Lena");
  });
});


describe("the one question of a mailbox that sends without a name", () => {
  const OWN = "Mila Brunner";
  const HELLO = "hello@milabrunner.example";
  type Rows = ReturnType<AskedAccount["rows"]>;
  /** An account of two mailboxes that keeps its answers as the server does. */
  function account(o: { offers?: (string | undefined)[]; answer?: AskedAccount["answer"] } = {}) {
    const base = ROSTER[0]!;
    let rows = [
      { ...base, id: "mb1", address: HELLO, displayName: null },
      { ...base, id: "mb2", address: "praxis@milabrunner.example", displayName: null, createdAt: "2026-09-02" },
    ].map((row, i) => {
      const offer = o.offers === undefined ? OWN : o.offers[i];
      return offer === undefined ? row : { ...row, senderNameOffer: offer };
    }) as unknown as Rows;
    const answers: [string, boolean][] = [];
    const asked: AskedAccount = {
      rows: () => rows,
      answer: async (id, use) => {
        answers.push([id, use]);
        if (o.answer) return o.answer(id, use);
        rows = rows.map((row) => {
          if (row.id !== id) return row;
          const { senderNameOffer: _gone, ...rest } = row;
          return { ...rest, displayName: use ? OWN : null } as Rows[number];
        });
        return { ok: true, value: { displayName: use ? OWN : null } };
      },
    };
    return { asked, answers, answeredElsewhere: (next: Rows) => { rows = next; } };
  }
  const REFUSED = { ok: false, refusal: { status: 500, code: null, message: "", details: {} } } as never;
  const S = W.sendAs;
  const group = () => screen.queryByRole("group", { name: S.question.replace("{name}", OWN) });
  const answerBy = async (name: string) => {
    await act(async () => { fireEvent.click(within(group()!).getByRole("button", { name })); });
    await rounds(2);
  };
  const sentAs = (w: WritingWorld) =>
    w.sent.flatMap((m) => (m.kind === "mail_send" ? ["senderName" in m ? m.senderName : "unsaid"] : []));
  const chord = async () => {
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("textbox", { name: W.subject }), { key: "Enter", ctrlKey: true });
    });
    await rounds(10);
  };

  it("stands between From and To, takes no keys, and Leave it ends it for good", async () => {
    const { asked, answers } = account({ offers: [OWN] });
    const w = await mountWriting({ view: true, asked });
    const ask = group()!;
    const to = screen.getByRole("combobox", { name: W.to });
    expect(ask.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.activeElement).toBe(to);
    expect(within(ask).getAllByRole("button").map((b) => b.textContent)).toEqual([S.use, S.leave]);

    within(ask).getByRole("button", { name: S.leave }).focus();
    await answerBy(S.leave);
    expect(answers).toEqual([["mb1", false]]);
    expect(group()).toBeNull();
    expect(screen.queryByText(OWN)).toBeNull();
    // The keys were in the group that went: they are at To again, and what was decided is said.
    expect(document.activeElement).toBe(screen.getByRole("combobox", { name: W.to }));
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toContain(`${W.from.label}: ${HELLO}`);
    await w.unmount();
    await mountWriting({ view: true, asked });
    expect(group()).toBeNull();
    expect(answers).toHaveLength(1);
  });

  it("Use the name names this mailbox alone, on the letter at once; another mailbox has its own question", async () => {
    const { asked, answers } = account();
    const w = await mountWriting({ view: true, asked });
    await act(async () => { w.now().onComposeFields({ ...w.now().compose, fromMailboxId: "mb2" }); });
    await rounds(2);
    await answerBy(S.use);
    expect(answers).toEqual([["mb2", true]]);
    expect(group()).toBeNull();
    expect(screen.getByText(OWN)).toBeTruthy();
    expect(w.now().composeFrom.mailboxId).toBe("mb2");
    await act(async () => { w.now().onComposeFields({ ...w.now().compose, fromMailboxId: "mb1" }); });
    await rounds(2);
    expect(group()).not.toBeNull();
    expect(screen.queryByText(OWN)).toBeNull();
  });

  it("typing, Escape and Send answer nothing, and the letter leaves with the question open", async () => {
    const { asked, answers } = account({ offers: [OWN] });
    const w = await mountWriting({ view: true, asked });
    await typeLetter("lena@example.invalid", "Shall we meet at noon?");
    // Still there once the letter was saved as a draft: it is the letter that was begun here.
    await vi.waitFor(() => expect(readComposeRow("acc-1")).not.toBeNull(), 8_000);
    await rounds(2);
    expect(group()).not.toBeNull();
    await chord();
    expect(sends(w)).toBe(1);
    expect(answers).toEqual([]);
    await w.unmount();
    const again = await mountWriting({ view: true, asked, scope: "acc-2" });
    await act(async () => {
      fireEvent.keyDown(within(group()!).getByRole("button", { name: S.use }), { key: "Escape" });
    });
    await rounds(4);
    expect(answers).toEqual([]);
    expect(sends(again)).toBe(0);
  });

  it("an answer that does not land keeps the letter and the choice, says so, and can be given again", async () => {
    let fails = true;
    const { asked, answers } = account({
      offers: [OWN],
      answer: async (_id, use) => (fails ? REFUSED : { ok: true, value: { displayName: use ? OWN : null } }),
    });
    const w = await mountWriting({ view: true, asked });
    await typeLetter("lena@example.invalid", "Shall we meet at noon?");
    within(group()!).getByRole("button", { name: S.use }).focus();
    await answerBy(S.use);
    expect(within(group()!).getByRole("alert").textContent).toBe(S.failed);
    expect(document.activeElement).toBe(within(group()!).getByRole("button", { name: S.use }));
    expect(w.now().compose.body).toContain("Shall we meet at noon?");
    expect(sendButton().disabled).toBe(false);
    fails = false;
    await answerBy(S.use);
    expect(group()).toBeNull();
    // The roster was not read anew yet: the name taken is on the letter all the same.
    expect(screen.getByText(OWN)).toBeTruthy();
    expect(answers).toHaveLength(2);
  });

  it("Send waits for a name on its way, by key too, and never past the wait's end", async () => {
    let land!: () => void;
    const { asked, answers } = account({
      offers: [OWN],
      answer: () => new Promise((resolve) => { land = () => resolve({ ok: true, value: { displayName: OWN } }); }),
    });
    const w = await mountWriting({ view: true, asked });
    await typeLetter("lena@example.invalid", "Shall we meet at noon?");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const use = within(group()!).getByRole("button", { name: S.use });
    await act(async () => {
      fireEvent.click(use);
      fireEvent.click(use);
    });
    expect(answers).toEqual([["mb1", true]]);
    expect(sendButton().disabled).toBe(true);
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("textbox", { name: W.subject }), { key: "Enter", ctrlKey: true });
    });
    expect(sends(w)).toBe(0);
    // Out of time: the mailbox is read again first, and only then is it said that nothing was kept.
    await act(async () => { vi.advanceTimersByTime(SENDER_NAME_WAIT_MS); });
    expect(within(group()!).getByRole("alert").textContent).toBe(S.failed);
    expect(sendButton().disabled).toBe(false);
    // The account's answer after all: the question is over.
    await act(async () => { land(); });
    expect(group()).toBeNull();
  });

  it("Leave it holds Send too, and another device's Use the name is on the letter before it can go", async () => {
    let land!: () => void;
    const { asked } = account({
      offers: [OWN],
      answer: () => new Promise((resolve) => { land = () => resolve({ ok: true, value: { displayName: OWN } }); }),
    });
    const w = await mountWriting({ view: true, asked });
    await typeLetter("lena@example.invalid", "Shall we meet at noon?");
    await answerBy(S.leave);
    expect(sendButton().disabled).toBe(true);
    await chord();
    expect(sends(w)).toBe(0);
    await act(async () => { land(); });
    await rounds(2);
    expect(screen.getByText(OWN)).toBeTruthy();
    expect(sendButton().disabled).toBe(false);
    await chord();
    expect(sentAs(w)).toEqual([OWN]);
  });

  it("every send and every appointment states the name its screen showed, a reply's too", async () => {
    const named = account({ offers: [] });
    named.answeredElsewhere(named.asked.rows().map((row) => ({ ...row, displayName: "Praxis Brunner" })));
    const w = await mountWriting({ view: true, asked: named.asked });
    await typeLetter("lena@example.invalid", "Shall we meet at noon?");
    await act(async () => { w.now().sendCompose(new Date(Date.UTC(2126, 0, 1, 8)).toISOString()); });
    await rounds(10);
    expect(sentAs(w)).toEqual(["Praxis Brunner"]);
    await w.unmount();
    resetComposerForTest();

    const bare = account({ offers: [] });
    const asks = { ...message("m-1"), mailboxId: "mb1" };
    const r = await mountWritingSurface({ sheet: [asks.id], messages: [asks], asked: bare.asked, scope: "acc-3" });
    await act(async () => { r.now().openReply(asks.id); });
    await rounds(4);
    await act(async () => { r.now().onReplyBody({ text: "Noon it is.", html: "" } as never); });
    await rounds(2);
    await act(async () => { r.now().sendReply(asks.id); });
    await rounds(10);
    expect(sentAs(r)).toEqual([null]);
  });

  it("a letter refused because the name changed stays, says why, and reads the mailbox again", async () => {
    const { asked, answeredElsewhere } = account({ offers: [OWN] });
    const w = await mountWriting({ view: true, asked });
    await typeLetter("lena@example.invalid", "Shall we meet at noon?");
    answeredElsewhere(asked.rows().map(({ senderNameOffer: _gone, ...row }) => ({ ...row, displayName: OWN })) as Rows);
    w.refuseSend.on = true;
    w.refuseSend.code = "sender_name_changed";
    await chord();
    expect(w.el.textContent).toContain(W.status.senderNameChanged);
    expect(w.now().compose.body).toContain("Shall we meet at noon?");
    // The From line shows the name the letter goes under now, before it is sent again.
    expect(screen.getByText(OWN)).toBeTruthy();
    expect(group()).toBeNull();
  });

  it("an answer for the mailbox left meanwhile says nothing on the one the letter goes from now", async () => {
    let land!: () => void;
    const { asked } = account({
      answer: () => new Promise((resolve) => { land = () => resolve({ ok: true, value: { displayName: OWN } }); }),
    });
    const w = await mountWriting({ view: true, asked });
    await answerBy(S.use);
    await act(async () => { w.now().onComposeFields({ ...w.now().compose, fromMailboxId: "mb2" }); });
    await rounds(2);
    const other = within(group()!).getByRole("button", { name: S.use });
    expect(other.getAttribute("aria-disabled")).not.toBe("true");
    await act(async () => { land(); });
    await rounds(2);
    expect(group()).not.toBeNull();
    expect(screen.queryByText(OWN)).toBeNull();
  });

  it("a refused letter opened after a restart holds its text and files, shows the name that stands, and goes", async () => {
    const draft = {
      id: "d-1", mailboxId: "mb1", threadId: null, inReplyToMessageId: null, to: [{ name: null, address: "lena@example.invalid" }],
      cc: [], bcc: [], subject: "Plans", body: "Here they are.", status: "draft", rationale: null,
      createdAt: "2026-09-02", updatedAt: "2026-09-02",
    } as unknown as EngineDraft;
    const plan = { filename: "plan.txt", contentType: "text/plain", contentBase64: "UGxhbg==", sizeBytes: 4 };
    const factory = new IDBFactory();
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    onTestFinished(() => void vi.unstubAllGlobals());
    const disk = () => new IndexedDbMirrorStore({ owner: "acc-1", factory, notices: () => null });
    // What a send refused over its sender name leaves on this device before it is closed.
    const before = await storeWith([], [draft], disk());
    await before.commitLocal([{ type: COMPOSE_FILE_TYPE, id: "refused:d-1", entity: { attachments: [plan] } }], []);
    (before as { close?: () => void }).close?.();

    const named = account({ offers: [] });
    named.answeredElsewhere(named.asked.rows().map((row) => ({ ...row, displayName: OWN })));
    const store = disk();
    await store.load();
    const w = await mountWriting({ view: true, asked: named.asked, store });
    await act(async () => { w.now().openDraft(draft); });
    await rounds(6);
    expect(w.now().compose).toMatchObject({ subject: "Plans", body: "Here they are.", attachments: [plan] });
    expect(screen.getByText(OWN)).toBeTruthy();
    await chord();
    expect(w.sent.filter((m) => m.kind === "mail_send")).toEqual([
      expect.objectContaining({ draftId: "d-1", senderName: OWN, attachments: [plan] }),
    ]);
  });

  it("what a screen reader is told is the name on the letter now, not the one once answered", async () => {
    const { asked, answeredElsewhere } = account({ offers: [OWN] });
    const w = await mountWriting({ view: true, asked });
    await typeLetter("lena@example.invalid", "Shall we meet at noon?");
    await answerBy(S.use);
    const said = () => screen.getAllByRole("status").map((s) => s.textContent).filter((text) => text?.includes(HELLO));
    expect(said()).toEqual([`${W.from.label}: ${OWN}, ${HELLO}`]);
    // Taken off in Settings on another device, and read again here.
    answeredElsewhere(asked.rows().map((row) => ({ ...row, displayName: null })));
    w.refuseSend.on = true;
    w.refuseSend.code = "sender_name_changed";
    await chord();
    expect(screen.queryByText(OWN)).toBeNull();
    expect(said()).toEqual([`${W.from.label}: ${HELLO}`]);
  });

  it("no question where the server offers no name, on a letter from the last session, a stored draft, or a reply", async () => {
    const none = account({ offers: [] });
    const first = await mountWriting({ view: true, asked: none.asked });
    expect(group()).toBeNull();
    await first.unmount();

    const { asked } = account({ offers: [OWN] });
    writeComposeDraft({ ...EMPTY_COMPOSE, to: "lena@example.invalid", subject: "Friday", body: "Begun before" }, "acc-1");
    const resumed = await mountWriting({ view: true, asked });
    expect(group()).toBeNull();
    await resumed.unmount();
    clearComposeDraft("acc-1");
    resetComposerForTest();

    const draft = {
      id: "d-1", mailboxId: "mb1", threadId: null, inReplyToMessageId: null, to: [], cc: [], bcc: [],
      subject: "Stored", body: "Stored words", status: "draft", updatedAt: "2026-09-02",
    } as unknown as EngineDraft;
    const stored = await mountWriting({ view: true, asked, drafts: [draft] });
    expect(group()).not.toBeNull();
    await act(async () => { stored.now().openDraft(draft); });
    await rounds(6);
    expect(stored.now().compose.subject).toBe("Stored");
    expect(group()).toBeNull();
    await stored.unmount();

    const asks = message("m-1");
    await mountWritingSurface({ sheet: [asks.id], messages: [asks], asked });
    expect(group()).toBeNull();
  });
});

describe("a letter's files between their landing and the screen that shows them", () => {
  const pdf = (filename: string) => ({ filename, contentType: "application/pdf", contentBase64: "b2xk" });
  const stands = (w: WritingWorld) => {
    const { subject, body, attachments } = w.now().compose;
    return { subject, body, files: (attachments ?? []).map((file) => file.filename) };
  };

  it("keeps a file that landed while the next word was typed", async () => {
    const w = await mountWritingSurface({ hash: "#/compose" });
    await act(async () => {
      const drawn = w.now();
      drawn.composeAttached.set([pdf("plan.pdf")]);
      drawn.onComposeFields({ ...drawn.compose, body: "Here is the plan." });
    });
    await rounds(2);
    expect(stands(w)).toEqual({ subject: "", body: "Here is the plan.", files: ["plan.pdf"] });
  });

  it("keeps a file off that was taken off while the next word was typed", async () => {
    const w = await mountWritingSurface({ hash: "#/compose" });
    await act(async () => w.now().composeAttached.set([pdf("plan.pdf"), pdf("old.pdf")]));
    await act(async () => {
      const drawn = w.now();
      drawn.composeAttached.set(drawn.composeAttached.now().slice(0, 1));
      drawn.onComposeFields({ ...drawn.compose, subject: "Plan" });
    });
    await rounds(2);
    expect(stands(w)).toEqual({ subject: "Plan", body: "", files: ["plan.pdf"] });
  });
});
