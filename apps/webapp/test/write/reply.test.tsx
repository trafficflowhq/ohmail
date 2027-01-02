import type { EngineDraft } from "@ohmail/wire";
/** @vitest-environment jsdom */
/**
 * THE REPLY OVER TODAY'S COMPOSITION: `write`'s reply sheet (the reader's slot, with the plain editor) drawn on the
 * composer record through `writingOf`. It stands only under the letter it answers; its people are folded into the
 * names the send goes to until they are changed; it leaves once however Send is pressed; a forward names nobody
 * until the person does, and a flagged letter is asked about first; offline it is kept and says so; Discard closes
 * it with its Undo.
 */
import { Blob as NodeBlob } from "node:buffer";
import type { Editor as TiptapEditor } from "@tiptap/react";
import { MutationRejectedError } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { htmlToPlainText, plainTextToOutboundBody } from "@trafficflow/core/mail";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import { resetComposerForTest } from "@ohmail/app-logic/writing/compose";
import { writeReplyDraft, writeReplyMeta } from "@ohmail/app-logic/writing/mail-send";
import { hasEditedQuotedHistory } from "@ohmail/app-logic/writing/rich-text";
import { UNDO_MS } from "@ohmail/app-logic/press";
import en from "../../messages/en.json";
import { act, message, replyDraft, storeWith, stubDom, waitFor } from "../_draft-shell.js";
import type { DraftReplyWire } from "@ohmail/app-logic/writing/draft-reply";
import { mountWriting, openSignature, rounds, unmountWritings, type WritingWorld } from "../_write-1-writing.js"; // Write over parts that stay (share write-1): today's words and keys leave

const W = en.write;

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
const sends = (w: WritingWorld) =>
  w.sent.filter((m) => m.kind === "mail_send") as unknown as {
    inReplyTo?: string | null;
    forwardOf?: string;
    body: string;
    html?: string | null;
    to?: { address: string }[];
    cc?: { address: string }[];
  }[];

async function open(
  how: "reply" | "forward",
  messages: EngineMessage[] = [message("m1")],
  sheet = ["m1"],
  more: Pick<NonNullable<Parameters<typeof mountWriting>[0]>, "draftWire" | "metered" | "noCredits" | "scope" | "signatures"> = {},
) {
  const w = await mountWriting({ messages, hash: "#/ohbox", sheet, ...more });
  await act(async () => (how === "reply" ? w.now().openReply("m1") : w.now().openForward("m1")));
  await rounds(6);
  return w;
}

/** The Tiptap editor behind Write's rich text box (ProseMirror's view stamps it on its own element). */
type RichBox = { editor?: { chain(): { selectAll(): { insertContent(w: string): { run(): boolean } } }; getText(): string } };

/**
 * A person writes `words` in place of what the box held. Write's text is the ground's rich editor (a
 * contenteditable, as every host mounts it): the words go in where the person's typing puts them, over a whole
 * selection; a line of the head (a plain field) takes them as before.
 */
/**
 * The quoted history is one named control while it is collapsed (Show quoted text); its own Edit stands once it
 * is shown. This is the two presses a person makes to write in it.
 */
async function editHistory(): Promise<void> {
  expect(screen.queryByRole("button", { name: W.history.edit })).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: W.history.show })); });
  const edit = await screen.findByRole("button", { name: W.history.edit });
  await act(async () => { fireEvent.click(edit); });
}

const box = () => screen.getByRole("textbox", { name: W.reply.text }) as HTMLElement & { editor: TiptapEditor };

/** Selects the quoted words and deletes them, as a person does: the quote's own frame stays, with nothing in it. */
async function deleteQuote(): Promise<void> {
  await editHistory();
  await screen.findByText(/The original wording/);
  await act(async () => {
    let quote = -1;
    const words: number[] = [];
    box().editor.state.doc.descendants((node, at) => {
      if (node.type.name === "quotedHistory") quote = at;
      if (quote >= 0 && node.isText) words.push(at, at + node.nodeSize);
    });
    box().editor.chain().setTextSelection({ from: words[0]!, to: words.at(-1)! }).deleteSelection().run();
  });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: W.history.hide })); });
}

async function write(name: string, words: string): Promise<void> {
  const box = (await screen.findByRole("textbox", { name })) as HTMLElement & RichBox;
  await act(async () => {
    if (box.editor) box.editor.chain().selectAll().insertContent(words).run();
    else fireEvent.change(box, { target: { value: words } });
  });
  await rounds(2);
}

async function person(line: string, address: string): Promise<void> {
  const typed = screen.getByRole("combobox", { name: line }) // a line that offers people is a combobox;
  await act(async () => {
    fireEvent.change(typed, { target: { value: address } });
  });
  await act(async () => {
    fireEvent.keyDown(typed, { key: "Enter" });
  });
  await rounds(2);
}

describe("the reply's sheet", () => {
  it("stands only under the letter it answers", async () => {
    await open("reply", [message("m1"), message("m2")], ["m2"]);
    expect(screen.queryByRole("region", { name: W.reply.label.replace("{name}", "The colleague") })).toBeNull();
    expect(screen.queryByRole("textbox", { name: W.reply.text })).toBeNull();
  });

  it("folds its people into the name the send goes to, and leaves once however Send is pressed", async () => {
    const original = "The earlier wording.";
    const w = await open("reply", [message("m1", { body: original })]);
    expect(screen.getByRole("region", { name: W.reply.label.replace("{name}", "The colleague") })).toBeTruthy();
    expect(screen.getByText("The colleague")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: W.to })).toBeNull();
    expect(sendButton().getAttribute("aria-disabled")).toBe("true");
    expect(sendButton().getAttribute("data-tip")).toBe(en.compose.needContent);
    expect(sendButton().getAttribute("aria-description"), "the reason reaches a screen reader").toBe(en.compose.needContent);
    await act(async () => { fireEvent.click(sendButton()); });
    expect(sends(w)).toEqual([]);
    await write(W.reply.text, "Noon works for me.");
    await editHistory();
    expect(await screen.findByText(/The earlier wording/)).toBeTruthy();
    w.sendGate.wait = new Promise(() => undefined);
    await act(async () => {
      fireEvent.click(sendButton());
      fireEvent.click(sendButton());
    });
    const text = screen.getByRole("textbox", { name: W.reply.text });
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        fireEvent.keyDown(text, { key: "Enter", ctrlKey: true, repeat: i > 0 });
      });
    }
    await rounds(10);
    expect(sends(w)).toHaveLength(1);
    expect(sends(w)[0]).toMatchObject({ inReplyTo: "m1", body: "Noon works for me." });
    expect(sends(w)[0]?.html).toBeUndefined();
    expect(sendButton().disabled).toBe(true);
  });

  it("unfolds into three lines seeded with whom the fold named; the send goes to the lines as changed", async () => {
    const w = await open("reply");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.reply.change }));
    });
    await rounds(2);
    expect(screen.getByRole("group", { name: W.to }).textContent).toContain("The colleague");
    await person(W.cc, "lena@example.invalid");
    await write(W.reply.text, "Adding Lena.");
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(10);
    expect(sends(w)).toHaveLength(1);
    expect(sends(w)[0]!.cc?.map((p) => p.address)).toEqual(["lena@example.invalid"]);
  });

  it("sends a one-word edit in reply all without either private reply", async () => {
    const threadId = "plan";
    const axel = { name: "Axel", address: "axel@example.invalid" };
    const lina = { name: "Lina", address: "lina@example.invalid" };
    const me = message("group").to[0]!;
    const messages = [
      message("group", { threadId, body: "Initial plan", to: [me, axel, lina], messageIdHeader: "group" }),
      message("axel", { threadId, body: "Only for Axel", from: me, to: [axel], answersId: "group", local: true }),
      message("lina", { threadId, body: "Only for Lina", from: me, to: [lina], answersId: "group", local: true }),
      message("update", { threadId, body: "Latest plan", to: [me, axel, lina], answersId: "group" }),
    ].map((m, i) => ({ ...m, date: new Date(Date.UTC(2026, 0, i + 1)).toISOString() }));
    const w = await mountWriting({ messages, view: true, hash: "#/ohbox", sheet: ["update"] });
    await act(async () => w.now().openReply("update", true));
    await rounds(6);
    await write(W.reply.text, "Thanks");
    await editHistory();
    const original = await screen.findByText(/Latest plan/);
    const text = Array.from(original.childNodes).find((node) => node.textContent === "Latest plan")!;
    const editor = box().editor;
    const start = editor.view.posAtDOM(text, 0);
    await act(async () => {
      editor.chain().setTextSelection({ from: start, to: start + "Latest".length }).insertContent("Final").run();
    });
    await act(async () => { fireEvent.click(sendButton()); });
    await rounds(10);
    expect(sends(w)).toHaveLength(1);
    const sent = sends(w)[0]!;
    expect(sent.inReplyTo).toBe("update");
    expect(sent.to?.map((p) => p.address)).toEqual([messages[3]!.from.address, axel.address, lina.address]);
    for (const part of [sent.body, sent.html]) {
      expect(part).toContain("Final");
      expect(part).toContain("plan");
      expect(part).not.toMatch(/Only for Axel|Only for Lina|Initial plan/);
    }
  });

  it("opens an older edited quote from another letter in view without changing it", async () => {
    const scope = "saved-quote";
    const saved = {
      text: "Thanks\nChanged plan\nOnly for Axel",
      html: '<p>Thanks</p><blockquote data-quoted-history="edited"><blockquote><p>Changed plan</p></blockquote>' +
        '<blockquote><p><span data-quoted-source="axel">Only for Axel</span></p></blockquote></blockquote>',
    };
    writeReplyDraft("m1", saved, scope);
    const w = await mountWriting({ view: true, messages: [message("m1", { body: "Latest plan" })], hash: "#/ohbox", sheet: ["m1"], scope });
    await act(async () => w.now().openReply("m1"));
    await rounds(6);
    expect(box().textContent).toContain("Only for Axel");
    expect(screen.getByRole("button", { name: W.history.hide }).getAttribute("aria-expanded")).toBe("true");
    expect(w.now().replyBody).toEqual(saved);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: W.history.edit })); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: W.history.restore })); });
    expect(box().textContent).toContain("Latest plan");
    expect(w.now().replyBody).toEqual({ text: "Thanks", html: "" });
  });

  it("sends the edited quoted history in both body formats", async () => {
    const w = await open("reply", [message("m1", { body: "The original wording." })]);
    const box = await screen.findByRole("textbox", { name: W.reply.text }) as HTMLElement & { editor: TiptapEditor };
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.reply.change }));
    });
    await rounds(2);
    expect(screen.getByRole("group", { name: W.to }).textContent).toContain("The colleague");
    await person(W.cc, "lena@example.invalid");
    await write(W.reply.text, "Adding Lena.");
    await editHistory();
    const original = await screen.findByText(/The original wording/);
    const text = Array.from(original.childNodes).find((node) => node.textContent === "The original wording.")!;
    const start = box.editor.view.posAtDOM(text, 0);
    await act(async () => {
      box.editor.chain().setTextSelection({ from: start, to: start + "The original wording.".length })
        .insertContent("The edited wording.").run();
    });
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(10);
    expect(sends(w)).toHaveLength(1);
    expect(sends(w)[0]!.cc?.map((p) => p.address)).toEqual(["lena@example.invalid"]);
    expect(sends(w)[0]).toMatchObject({
      inReplyTo: "m1",
      body: expect.stringContaining("The edited wording."),
      html: expect.stringContaining("The edited wording."),
    });
    expect(sends(w)[0]?.body).not.toContain("The original wording.");
  });

  it("says an inline quote edit could not be saved and keeps the edit", async () => {
    const w = await open("reply");
    const mutate = w.engine.mutate.bind(w.engine);
    let refused = false;
    w.engine.mutate = async (mutation, options) => {
      if (mutation.kind !== "draft_save") return mutate(mutation, options);
      refused = true;
      return { id: "refused", key: "refused", status: "rolled_back", seq: null,
        error: new MutationRejectedError("The server did not save the edited quoted history.", {
          code: "draft_unsaved", retryable: false,
        }),
      };
    };
    const box = await screen.findByRole("textbox", { name: W.reply.text }) as HTMLElement & { editor: TiptapEditor };
    const html = '<p>My reply</p><blockquote data-quoted-history="edited"><p>My edited quote</p></blockquote>';
    await act(async () => { box.editor.commands.setContent(html, { emitUpdate: true }); });
    await waitFor(() => refused, "the draft save was refused");
    expect(screen.getByText(en.compose.draftNotSaved)).toBeTruthy();
    expect(w.now().replyBody.html).toBe(html);
  });

  it("sends the destination's original after pasting from a folded forward", async () => {
    const { FIXED_NOW, makeDeps, seedSession, seedMailbox, seedMessage, seedBody } =
      await import("../../../../packages/api/test/helpers.js");
    const { dbFor, draftsService, sendService } = await import("@trafficflow/services/mail");
    // PGlite's template uses the Node Blob API, which jsdom's Blob does not implement.
    vi.stubGlobal("Blob", NodeBlob);
    const { db } = await makeDeps(FIXED_NOW).finally(() => vi.unstubAllGlobals());
    const account = await seedSession(db, { now: FIXED_NOW });
    const recipient = ["forward-recipient", "example.invalid"].join("@");
    const mailboxId = await seedMailbox(db, { accountId: account.accountId, address: recipient });
    const original = await seedMessage(db, { accountId: account.accountId, mailboxId, subject: "Destination letter",
      fromAddress: recipient, date: FIXED_NOW, nativeLocator: { folder: "INBOX", ref: "7:2" } });
    await seedBody(db, { messageId: original.id, text: "Destination original wording." });

    const source = await open("forward", [message("m1", { body: "Source original wording." })]);
    const sourceBox = await screen.findByRole("textbox", { name: W.reply.forwardText }) as HTMLElement & { editor: TiptapEditor };
    await write(W.reply.forwardText, "Shared visible note.");
    await act(async () => { sourceBox.editor.chain().selectAll().toggleBold().run(); });
    fireEvent.click(screen.getByRole("button", { name: W.history.show }));
    await screen.findByText(/Source original wording/);
    fireEvent.click(screen.getByRole("button", { name: W.history.hide }));
    await act(async () => { sourceBox.editor.commands.selectAll(); });
    const clipboard = new Map<string, string>();
    fireEvent(sourceBox, Object.assign(new Event("copy", { bubbles: true, cancelable: true }), {
      clipboardData: { clearData: () => clipboard.clear(), setData: (kind: string, value: string) => clipboard.set(kind, value) },
    }));
    expect(clipboard.get("text/html")).toContain("data-pm-slice");
    expect(clipboard.get("text/html")).toContain("<strong>Shared visible note.</strong>");
    expect(clipboard.get("text/plain")).toBe("Shared visible note.");
    expect(clipboard.get("text/html")).not.toContain("Source original wording.");
    await source.unmount();

    const destination = await mountWriting({ messages: [message(original.id, { body: "Destination original wording." })],
      hash: "#/ohbox", sheet: [original.id] });
    await act(async () => { destination.now().openForward(original.id); });
    const box = await screen.findByRole("textbox", { name: W.reply.forwardText });
    fireEvent(box, Object.assign(new Event("paste", { bubbles: true, cancelable: true }), {
      clipboardData: { types: [...clipboard.keys()], getData: (kind: string) => clipboard.get(kind) ?? "" },
    }));
    await person(W.to, recipient);
    await act(async () => { fireEvent.click(sendButton()); });
    await waitFor(() => destination.sent.some((mutation) => mutation.kind === "mail_send"), "the forward was pressed");
    const outgoing = destination.sent.find((mutation) => mutation.kind === "mail_send")!;
    expect(outgoing.html).toContain("<strong>Shared visible note.</strong>");
    expect(outgoing.forwardOf).toBe(original.id);
    expect(outgoing.html ?? "").not.toContain("data-quoted-history");

    const ctx = { db: dbFor(db, account.accountId), accountId: account.accountId, userId: account.userId,
      now: () => FIXED_NOW, requestId: "clipboard-forward" };
    const draft = await draftsService.create(ctx, { mailboxId, subject: outgoing.subject!,
      forwardOfMessageId: original.id, to: outgoing.to!, ...(outgoing.html ? { html: outgoing.html } : { body: outgoing.body }) });
    const delivered: Array<{ text?: string; html?: string }> = [];
    const sent = await sendService.send(ctx, draft.draft.id, "clipboard-forward", {
      openSendAdapter: async () => ({
        async send(value) { delivered.push(value); return { providerMessageId: value.messageId! }; },
        async messageInSent() { return false; },
        async close() {},
      }),
    }, { forwardOf: original.id });
    expect(sent.status).toBe("sent");
    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.text).toContain("Shared visible note.");
    expect(delivered[0]?.text).toContain("Destination original wording.");
    expect(delivered[0]?.text).not.toContain("Source original wording.");
    expect(delivered[0]?.html).toContain("<strong>Shared visible note.</strong>");
    expect(delivered[0]?.html).toContain("Destination original wording.");
    expect(delivered[0]?.html).not.toContain("Source original wording.");
  }, 30_000);

  it("a reply-all folds into everyone the send goes to, the person's own address left out", async () => {
    const letter = message("m1", {
      to: [
        { address: "me@example.invalid", name: "Me" },
        { address: "lena@example.invalid", name: "Lena" },
      ],
      cc: [{ address: "max@example.invalid", name: "Max" }],
    } as Partial<EngineMessage>);
    const w = await mountWriting({ messages: [letter], hash: "#/ohbox", sheet: ["m1"] });
    await act(async () => w.now().openReply("m1", true));
    await rounds(6);
    expect(screen.getByText("The colleague, Lena · Cc Max")).toBeTruthy();
    await write(W.reply.text, "Noon for all of us.");
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(10);
    expect(sends(w)).toHaveLength(1);
    expect(sends(w)[0]!.to?.map((p) => p.address)).toEqual(["colleague@example.invalid", "lena@example.invalid"]);
    expect(sends(w)[0]!.cc?.map((p) => p.address)).toEqual(["max@example.invalid"]);
  });

  it("a forward names nobody: Send rests until a person is in To, then one send carries the original", async () => {
    const w = await open("forward", [message("m1", { body: "The earlier wording." })]);
    expect(screen.queryByText("The original message is added when you send.")).toBeNull();
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: W.subject }).readOnly).toBe(true);
    await write(W.reply.forwardText, "For your files.");
    await editHistory();
    expect(await screen.findByText(/The earlier wording/)).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
    await person(W.to, "lena@example.invalid");
    expect(sendButton().disabled).toBe(false);
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(10);
    expect(sends(w)).toHaveLength(1);
    expect(sends(w)[0]?.html).toBeUndefined();
    expect(sends(w)[0]).toMatchObject({ forwardOf: "m1", body: "For your files." });
    expect(sends(w)[0]!.to?.map((p) => p.address)).toEqual(["lena@example.invalid"]);
  });

  it("a forward of a letter ohmail flagged asks first: nothing is written or sent until Forward", async () => {
    const flagged = message("m1", { sensitivity: { no_forward: true, category: "otp" } } as Partial<EngineMessage>);
    const w = await open("forward", [flagged]);
    expect(screen.getByRole("alertdialog", { name: W.reply.ask.question }).textContent).toContain(W.reply.ask.otp);
    expect(screen.queryByRole("textbox", { name: W.reply.forwardText })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.reply.ask.confirm }));
    });
    await rounds(4);
    expect(screen.getByRole("textbox", { name: W.reply.forwardText })).toBeTruthy();
    expect(sends(w)).toHaveLength(0);
  });

  it("offline, keeps the reply and says it goes once the connection is back", async () => {
    const w = await open("reply");
    await write(W.reply.text, "Written on the train.");
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => false });
    w.offline.on = true;
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(20);
    expect(screen.getByRole("status").textContent).toContain(W.status.offline);
    expect(replyText()).toBe(
      "Written on the train.",
    );
  });

  it("Discard closes it at once, and its Undo opens it again with its words", async () => {
    const w = await open("reply");
    await write(W.reply.text, "Not yet.");
    await rounds(4);
    await act(async () => {
      fireEvent.click(within(screen.getByRole("toolbar", { name: W.verbs })).getByRole("button", { name: W.discard }));
    });
    await rounds(6);
    expect(w.replyTo()).toBeNull();
    expect(screen.queryByRole("textbox", { name: W.reply.text })).toBeNull();
    const said = w.reports.find((r) => r.message === en.compose.toastDiscard);
    await act(async () => said!.options!.onAction!());
    await rounds(6);
    expect(replyText()).toBe("Not yet.");
    expect(sends(w)).toHaveLength(0);
  });
});

/** The drafter's wire: every purchase with its key, each answered by the gate the case holds. */
function drafter(fromText: "door" | "none" = "door") {
  const bought: { messageId: string; key: string; fullConversation?: boolean }[] = [];
  const fromWords: { body: unknown; key: string }[] = [];
  const state = { gate: null as Promise<void> | null };
  const wire: DraftReplyWire = {
    configured: () => true,
    create: async (messageId, key, _preview, ...options: [fullConversation?: boolean]) => {
      bought.push({ messageId, key, ...(options[0] === true ? { fullConversation: true } : {}) });
      if (state.gate) await state.gate;
      return { draftId: "d-drafted" };
    },
    read: async (draftId) =>
      draftId === "d-words"
        ? { body: "Drafted from your words: noon suits me.", html: null }
        : { body: "Drafted: noon suits me.", html: null },
    fromText:
      fromText === "none"
        ? "none"
        : async (body, key) => {
            fromWords.push({ body, key });
            if (state.gate) await state.gate;
            return { draftId: "d-words" };
          },
  };
  return { wire, bought, fromWords, state };
}
const draftButton = (label: string): HTMLButtonElement => screen.getByRole("button", { name: label }) as HTMLButtonElement;
/** The AI control's press opens the ways to draft; the draft is the first of them, named as the control is. */
async function pressDraft(label: string): Promise<void> {
  await act(async () => {
    fireEvent.click(draftButton(label));
  });
  const ways = screen.getByRole("menu", { name: label });
  await act(async () => {
    fireEvent.click(within(ways).getByRole("menuitem", { name: label }));
  });
}
/** The AI control, whichever draft its press would make now. */
const aiControl = (): HTMLButtonElement =>
  screen.getByRole("button", {
    name: new RegExp(`^(${[W.draft.verb, W.draft.fromText, W.draft.again].join("|")})$`),
  }) as HTMLButtonElement;
/** The words the reply's text box shows (Write's rich editor: its text). */
const replyText = (): string => {
  const box = screen.getByRole("textbox", { name: W.reply.text }) as HTMLElement & RichBox;
  if (!box.editor) throw new Error("the reply's text box is no rich editor");
  return box.editor.getText();
};

async function shareFullConversation(d: ReturnType<typeof drafter>, text?: string): Promise<void> {
  const purchases = () => d.fromWords.length + d.bought.length;
  const before = purchases();
  /* No button of its own: the second way in the AI control's menu. */
  expect(screen.queryByRole("button", { name: "Use full conversation" })).toBeNull();
  const offer = async () => {
    await act(async () => { fireEvent.click(aiControl()); });
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Use full conversation" })); });
  };
  await offer();
  const dialog = screen.getByRole("dialog", { name: "Use full conversation" });
  expect(dialog.textContent).toMatch(/your typed text.*full stored text.*earlier messages.*configured AI provider/i);
  expect(purchases()).toBe(before);
  await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" })); });
  expect(purchases()).toBe(before);

  await offer();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Share and draft" })); });
  await rounds(10);
  expect(purchases()).toBe(before + 1);
  if (text === undefined) expect(d.bought.at(-1)).toMatchObject({ messageId: "m1", fullConversation: true });
  else expect(d.fromWords.at(-1)?.body).toEqual({ text, inReplyToMessageId: "m1", proposalOnly: true, fullConversation: true });
}

describe("draft reply in one press", () => {
  it("says its price before the press, buys once however often pressed while it runs, and lands in the reply", async () => {
    const d = drafter();
    const w = await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
    expect(draftButton(W.draft.verb).getAttribute("data-tip")).toContain("15");
    expect(document.body.textContent).toContain("15 credits");
    expect(d.bought).toEqual([]);
    let release = (): void => undefined;
    d.state.gate = new Promise((r) => (release = r));
    await pressDraft(W.draft.verb);
    await act(async () => {
      fireEvent.click(draftButton(W.draft.running));
    });
    expect(d.bought).toHaveLength(1);
    expect(d.bought[0]!.messageId).toBe("m1");
    await act(async () => release());
    await rounds(10);
    await screen.findByRole("textbox", { name: W.reply.text });
    expect(replyText()).toBe("Drafted: noon suits me.");
    expect(sends(w)).toHaveLength(0);
    await shareFullConversation(d);
  });

  it("the AI control's press opens its two ways, the draft first and Use full conversation second, neither a button of its own", async () => {
    const d = drafter();
    await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
    expect(screen.queryByRole("button", { name: W.draft.fullTitle })).toBeNull();
    const control = draftButton(W.draft.verb);
    expect(control.getAttribute("aria-haspopup")).toBe("menu");
    await act(async () => {
      fireEvent.click(control);
    });
    /* The press asks nothing of the drafter: it offers the ways. */
    expect(d.bought).toEqual([]);
    expect(control.getAttribute("aria-expanded")).toBe("true");
    const ways = screen.getByRole("menu", { name: W.draft.verb });
    expect(within(ways).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      W.draft.verb,
      W.draft.fullTitle,
    ]);
  });

  it("over typed words, the draft takes their place and the person's own text is one tab away; Send sends the one shown", async () => {
    /* A host with no door for drafting from the person's words: the plain Draft reply over typed words. */
    const d = drafter("none");
    const w = await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
    await write(W.reply.text, "My own words.");
    await pressDraft(W.draft.verb);
    await rounds(10);
    expect(replyText()).toBe("Drafted: noon suits me.");
    expect(screen.getByRole("button", { name: W.draft.draft }).getAttribute("aria-pressed")).toBe("true");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.draft.yours }));
    });
    await rounds(4);
    expect(replyText()).toBe("My own words.");
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(10);
    expect(sends(w)).toHaveLength(1);
    expect(sends(w)[0]!.body).toBe("My own words.");
    expect(d.bought).toHaveLength(1);
  });

  it("where drafting is not charged, no price is said", async () => {
    const d = drafter();
    await open("reply", [message("m1")], ["m1"], { draftWire: d.wire, metered: false });
    expect(draftButton(W.draft.verb).getAttribute("data-tip")).toBe(W.draft.verb);
    expect(document.body.textContent).not.toContain("credits");
  });

  it("a forward offers no draft", async () => {
    const d = drafter();
    await open("forward", [message("m1")], ["m1"], { draftWire: d.wire });
    expect(screen.queryByRole("button", { name: W.draft.verb })).toBeNull();
  });
});

describe("draft from your text", () => {
  it("while the reply holds typed words the control says so, with its price; nothing is asked before the press", async () => {
    const d = drafter();
    await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
    expect(screen.queryByRole("button", { name: W.draft.fromText })).toBeNull();
    await write(W.reply.text, "noon ok, bring the glaze");
    expect(draftButton(W.draft.fromText).getAttribute("data-tip")).toContain("15");
    expect(document.body.textContent).toContain("15 credits");
    expect(d.fromWords).toEqual([]);
    expect(d.bought).toEqual([]);
  });

  it("one press drafts from those words for this letter, once however often pressed while it runs", async () => {
    const d = drafter();
    const w = await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
    await write(W.reply.text, "noon ok, bring the glaze");
    let release = (): void => undefined;
    d.state.gate = new Promise((r) => (release = r));
    await pressDraft(W.draft.fromText);
    await act(async () => {
      fireEvent.click(draftButton(W.draft.running));
    });
    expect(d.fromWords).toEqual([
      { body: { text: "noon ok, bring the glaze", inReplyToMessageId: "m1", proposalOnly: true }, key: d.fromWords[0]!.key },
    ]);
    expect(d.bought).toEqual([]);
    await act(async () => release());
    await rounds(10);
    expect(replyText()).toBe("Drafted from your words: noon suits me.");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.draft.yours }));
    });
    await rounds(4);
    expect(replyText()).toBe("noon ok, bring the glaze");
    expect(sends(w)).toHaveLength(0);
  });

  it("a second press after the draft landed is a new purchase under a new key", async () => {
    const d = drafter();
    await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
    await write(W.reply.text, "noon ok");
    await pressDraft(W.draft.fromText);
    await rounds(10);
    await pressDraft(W.draft.again);
    await rounds(10);
    expect(d.fromWords).toHaveLength(2);
    expect(d.fromWords[1]!.body).toEqual({ text: "noon ok", inReplyToMessageId: "m1", proposalOnly: true });
    expect(d.fromWords[1]!.key).not.toBe(d.fromWords[0]!.key);
    await shareFullConversation(d, "noon ok");
  });

  it("where the host has no door for it the word is not drawn: the plain control stands and nothing is asked", async () => {
    const d = drafter("none");
    await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
    await write(W.reply.text, "noon ok, bring the glaze");
    expect(screen.queryByRole("button", { name: W.draft.fromText })).toBeNull();
    expect(draftButton(W.draft.verb)).toBeTruthy();
    expect(d.fromWords).toEqual([]);
    expect(d.bought).toEqual([]);
  });

  it("an empty balance the host knows of is said before the press, with no price", async () => {
    const d = drafter();
    await open("reply", [message("m1")], ["m1"], { draftWire: d.wire, noCredits: true });
    await write(W.reply.text, "noon ok");
    expect(document.body.textContent).toContain(W.draft.noCredits);
    expect(document.body.textContent).not.toContain("15 credits");
    expect(draftButton(W.draft.fromText).getAttribute("data-tip")).toBe(W.draft.fromText);
    expect(d.fromWords).toEqual([]);
  });

  it("a host that hands no draft wire (the demo) draws no draft control: no Draft reply, no Draft from your text", async () => {
    await open("reply");
    await write(W.reply.text, "noon ok, bring the glaze");
    expect(screen.queryByRole("button", { name: W.draft.verb })).toBeNull();
    expect(screen.queryByRole("button", { name: W.draft.fromText })).toBeNull();
    expect(document.body.textContent).not.toContain("15 credits");
  });

  it("on another letter while a draft is being written, the control says it waits and a press asks nothing", async () => {
    const d = drafter();
    const orchard = message("m2");
    const w = await open("reply", [message("m1"), { ...orchard, from: { ...orchard.from, name: "Orchard grower" } }],
      ["m1", "m2"], { draftWire: d.wire });
    let release = (): void => undefined;
    d.state.gate = new Promise((r) => (release = r));
    await pressDraft(W.draft.verb);
    await act(async () => w.now().openReply("m2"));
    await rounds(6);
    const waiting = draftButton(W.draft.waiting);
    expect(waiting.disabled).toBe(true);
    await act(async () => {
      fireEvent.click(waiting);
    });
    expect(d.bought).toHaveLength(1);
    expect(d.fromWords).toEqual([]);
    await write(W.reply.text, "I can bring two ladders after lunch.");
    w.asked.length = 0;

    await act(async () => release());
    await rounds(10);

    expect(replyText()).toBe("I can bring two ladders after lunch.");
    expect(screen.getByText("Orchard grower")).toBeTruthy();
    expect(w.asked).toEqual([]);
    await act(async () => w.now().openReply("m1"));
    await rounds(8);
    expect(replyText()).toBe("Drafted: noon suits me.");
    expect(sends(w)).toEqual([]);
  });
});

/**
 * A drafter whose every purchase answers a draft of its own: "first draft", "second draft", ...; `gate` holds the next.
 * Like the server, each purchase writes a row of its own (`rows`, while not discarded).
 */
function serial(fromText: "door" | "none" = "door") {
  const asked: { kind: "reply" | "words"; key: string; body?: unknown; messageId?: string }[] = [];
  const state = { gate: null as Promise<void> | null };
  const rows = new Set<string>();
  let n = 0;
  const names = ["first draft", "second draft", "third draft", "fourth draft", "fifth draft"];
  const wire: DraftReplyWire = {
    configured: () => true,
    discard: async (draftId) => rows.delete(draftId),
    create: async (messageId, key) => {
      asked.push({ kind: "reply", key, messageId });
      n += 1;
      const mine = n;
      if (state.gate) await state.gate;
      rows.add(`d-${mine}`);
      return { draftId: `d-${mine}` };
    },
    read: async (draftId) => ({ body: names[Number(draftId.slice(2)) - 1] ?? "?", html: null }),
    fromText:
      fromText === "none"
        ? "none"
        : async (body, key) => {
            asked.push({ kind: "words", key, body });
            n += 1;
            const mine = n;
            if (state.gate) await state.gate;
            rows.add(`d-${mine}`);
            return { draftId: `d-${mine}` };
          },
  };
  return { wire, asked, state, rows };
}
/** A press by name; the AI control's press opens its ways to draft, and the draft named as it is is taken. */
const press = async (label: string, settle = 10): Promise<void> => {
  const button = screen.getByRole("button", { name: label });
  if (button.getAttribute("aria-haspopup") === "menu") await pressDraft(label);
  else
    await act(async () => {
      fireEvent.click(button);
    });
  await rounds(settle);
};

async function checkDraftSpacing(scope: string, first: string, second: string): Promise<void> {
  const { serializeDraftBody, sanitizeOutboundHtml } = await import("../../../../packages/services/src/outbound-html.js");
  const drafted = (body: string) => {
    const promoted = plainTextToOutboundBody(body);
    const stored = serializeDraftBody(promoted.html);
    return { body: stored.text, html: stored.html };
  };
  const d = serial();
  d.wire.read = vi.fn<DraftReplyWire["read"]>()
    .mockResolvedValueOnce(drafted(first.replace("\n\n", "\r\n\r\n\r\n")))
    .mockResolvedValueOnce(drafted(second));
  const signature = "Pat\nWorkshop";
  const w = await open("reply", [message("m1")], ["m1"], { draftWire: d.wire, scope, signatures: { mb1: signature } });
  await write(W.reply.text, "Please confirm the date.");
  await press(W.draft.fromText);
  expect(screen.getByRole("button", { name: W.draft.draft }).getAttribute("aria-pressed")).toBe("true");
  expect(replyText().split("\n")).toEqual(first.split("\n"));
  await press(W.draft.again);
  expect(replyText().split("\n")).toEqual(second.split("\n"));
  await openSignature();
  expect(screen.getByRole("textbox", { name: W.signature.label }).textContent).toBe(signature);
  await press(W.send);
  const [sent] = sends(w);
  expect(sent?.body).toBe(`${second}\n\n${signature}`);
  const markup = document.createElement("div");
  markup.innerHTML = sanitizeOutboundHtml(sent!.html!);
  const [draft, signed] = markup.children;
  expect(draft?.innerHTML).toBe(second.replaceAll("\n", "<br>"));
  expect(htmlToPlainText(draft!.outerHTML)).toBe(second);
  expect(htmlToPlainText(signed!.outerHTML)).toBe(signature);
}

describe("the person's own text, one tab away", () => {
  it("Draft again keeps the person's own words one tab away", async () => {
    const d = serial();
    await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
    await write(W.reply.text, "noon ok");
    await press(W.draft.fromText);
    expect(replyText()).toBe("first draft");
    await press(W.draft.again);
    expect(d.asked.map((a) => a.kind)).toEqual(["words", "words"]);
    expect(replyText()).toBe("second draft");
    await press(W.draft.yours, 4);
    expect(replyText()).toBe("noon ok");
    await unmountWritings();
    resetComposerForTest();

    for (const [scope, first, second] of [
      ["english-draft", "Hello,\n\nMonday works.\nI'll bring the notes.\n\nThanks!", "Hi,\n\nTuesday works.\nSee you there!"],
      ["german-draft", "Hallo,\n\nMontag passt.\nIch bringe die Notizen mit.\n\nDanke!", "Guten Tag,\n\nDienstag passt.\nBis dann!"],
    ] as const) {
      await checkDraftSpacing(scope, first, second);
      await unmountWritings();
      resetComposerForTest();
    }
    await unmountWritings();
    resetComposerForTest();
    await wordsTypedDuringProposalStayVisible();
  });

  it("Draft again keeps the person's own words one tab away where the host has no door for drafting from them", async () => {
    const d = serial("none");
    await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
    await write(W.reply.text, "noon ok");
    await press(W.draft.verb);
    expect(replyText()).toBe("first draft");
    await press(W.draft.again);
    expect(d.asked.map((a) => a.kind)).toEqual(["reply", "reply"]);
    expect(replyText()).toBe("second draft");
    await press(W.draft.yours, 4);
    expect(replyText()).toBe("noon ok");
  });

  it("the reply closed and opened again keeps the person's own words one tab away", async () => {
    const d = serial();
    const w = await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
    await write(W.reply.text, "noon ok");
    await press(W.draft.fromText);
    expect(replyText()).toBe("first draft");
    await act(async () => w.now().closeReply());
    await rounds(8);
    expect(screen.queryByRole("textbox", { name: W.reply.text })).toBeNull();
    await act(async () => w.now().openReply("m1"));
    await rounds(8);
    expect(replyText()).toBe("first draft");
    await press(W.draft.yours, 4);
    expect(replyText()).toBe("noon ok");
    await unmountWritings();
    resetComposerForTest();
    await keepOneCopyOfAuthoredWords();
  });

  it("a draft over a reply whose quote was deleted leaves it deleted, as often as it is drafted", async () => {
    const d = serial();
    const w = await open("reply", [message("m1", { body: "The original wording." })], ["m1"], { draftWire: d.wire });
    await write(W.reply.text, "noon ok");
    await deleteQuote();
    await press(W.draft.fromText);
    expect(replyText().trim()).toBe("first draft");
    expect(hasEditedQuotedHistory(w.now().replyBody.html)).toBe(true);
    // A letter typed and taken back leaves the draft as it landed: the next one is made from the person's words again.
    await act(async () => { box().editor.commands.insertContentAt(1, "x"); });
    await act(async () => { box().editor.commands.deleteRange({ from: 1, to: 2 }); });
    await press(W.draft.again);
    expect(d.asked.map((a) => (a.body as { text?: string } | undefined)?.text ?? a.body)).toEqual(["noon ok", "noon ok"]);
    expect(replyText().trim()).toBe("second draft");
    await press(W.draft.yours, 4);
    expect(replyText().trim()).toBe("noon ok");
    await press(W.draft.draft, 4);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: W.history.show })); });
    expect(screen.queryByText(/The original wording/)).toBeNull();
    await act(async () => { fireEvent.click(sendButton()); });
    await rounds(10);
    expect(sends(w)).toHaveLength(1);
    expect(sends(w)[0]!.body).toContain("second draft");
    expect(hasEditedQuotedHistory(sends(w)[0]!.html)).toBe(true);
  });

  it.each([["draft", "yours"], ["yours", "draft"]] as const)("a quote deleted under %s is deleted under %s, until Reset", async (under, other) => {
    const w = await open("reply", [message("m1", { body: "The original wording." })], ["m1"], { draftWire: serial().wire });
    await write(W.reply.text, "noon ok");
    await press(W.draft.fromText);
    if (under === "yours") await press(W.draft.yours, 4);
    await deleteQuote();
    await press(W.draft[other], 4);
    expect(hasEditedQuotedHistory(w.now().replyBody.html)).toBe(true);
    await editHistory();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: W.history.restore })); });
    await rounds(4);
    await press(other === "draft" ? W.draft.again : W.draft.fromText);
    expect(hasEditedQuotedHistory(w.now().replyBody.html)).toBe(false);
  });

  it("a reload keeps the person's own words and their quote edit one tab away, the draft still shown", async () => {
    const d = serial();
    const scope = "reply-own-reload";
    const w = await open("reply", [message("m1", { body: "The original wording." })], ["m1"], { draftWire: d.wire, scope });
    const box = await screen.findByRole("textbox", { name: W.reply.text }) as HTMLElement & { editor: TiptapEditor };
    const own = '<p>noon ok</p><blockquote data-quoted-history="edited"><p>My edited quote</p></blockquote>';
    await act(async () => { box.editor.commands.setContent(own, { emitUpdate: true }); });
    await rounds(4);
    await press(W.draft.fromText);
    expect(replyText()).toBe("first draft");
    await act(async () => new Promise((r) => setTimeout(r, 2_300)));
    await rounds(6);
    await w.unmount();
    resetComposerForTest();

    const again = await mountWriting({ messages: [message("m1", { body: "The original wording." })], hash: "#/ohbox", sheet: ["m1"], draftWire: d.wire, store: w.store, scope });
    await act(async () => again.now().openReply("m1"));
    await rounds(8);
    expect(replyText()).toBe("first draft");
    await press(W.draft.yours, 4);
    expect(replyText()).toContain("noon ok");
    expect(again.now().replyBody.html).toContain("My edited quote");
    await press(W.draft.draft, 4);
    await act(async () => new Promise((r) => setTimeout(r, 2_300)));
    await rounds(6);
    await again.unmount();
    resetComposerForTest();

    // A fresh browser opens the same reply from Drafts with both versions on its single row.
    const third = await mountWriting({ messages: [message("m1", { body: "The original wording." })], hash: "#/ohbox", sheet: ["m1"], draftWire: d.wire, store: w.store, scope: "reply-in-another-browser" });
    const rows = third.engine.read().list<{ id: string; inReplyToMessageId?: string | null }>("draft")
      .filter((r) => r.inReplyToMessageId === "m1");
    expect(rows).toHaveLength(1);
    await act(async () => third.now().openDraft(rows[0] as never));
    await rounds(8);
    expect(replyText()).toBe("first draft");
    await press(W.draft.yours, 4);
    expect(third.now().replyBody.html).toContain("My edited quote");

    // A second saved reply to the same letter starts with its own words and choices.
    await act(async () => {
      await third.engine.mutate({
        kind: "draft_save", draftId: null, mailboxId: "mb1", inReplyToMessageId: "m1",
        subject: "Re: Subject m1", body: "Words from a different draft", to: [], cc: [], bcc: [],
      });
    });
    const other = third.engine.read().list<EngineDraft>("draft").find((row) => row.id !== rows[0]!.id)!;
    expect(other).toBeDefined();
    await act(async () => third.now().openDraft(other));
    await rounds(8);
    expect(replyText()).toBe("Words from a different draft");
    expect(screen.queryByRole("button", { name: W.draft.yours })).toBeNull();
    await unmountWritings();
    resetComposerForTest();
    await unsavedVersionSwitchSurvivesAnotherTab();

    await unmountWritings();
    resetComposerForTest();
    await keptReplyReopensAfterErasure();
    await unmountWritings();
    resetComposerForTest();
    await identicalProposalsKeepBothAuthors();
  });

  it("three drafts of one reply stay one draft: no purchase leaves a row of its own, and Discard leaves none", async () => {
    const d = serial();
    const w = await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
    await write(W.reply.text, "noon ok");
    await press(W.draft.fromText);
    await press(W.draft.again);
    await press(W.draft.again);
    /* The pause writes the reply into its own row: the one draft Drafts lists. */
    await act(async () => new Promise((r) => setTimeout(r, 2_300)));
    await rounds(8);
    const listed = (): string[] =>
      w.engine.read().list<{ id: string; status: string }>("draft").filter((x) => x.status === "draft").map((x) => x.id);
    const written = { text: replyText(), purchases: d.asked.length, left: [...d.rows], listed: listed().length };
    await press(W.draft.yours, 4);
    const yours = replyText();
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

  it("a discarded reply lets its own text go: opened again, it has no Your text", async () => {
    const d = serial();
    const w = await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
    await write(W.reply.text, "noon ok");
    await press(W.draft.fromText);
    expect(screen.getByRole("button", { name: W.draft.yours })).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(screen.getByRole("toolbar", { name: W.verbs })).getByRole("button", { name: W.discard }));
    });
    await rounds(6);
    await act(async () => w.now().openReply("m1"));
    await rounds(8);
    expect(replyText()).toBe("");
    expect(screen.queryByRole("button", { name: W.draft.yours })).toBeNull();

    // Discarding from Drafts clears the same alternate version after the reply is saved.
    await write(W.reply.text, "Words to discard.");
    await press(W.draft.fromText);
    await act(async () => new Promise((r) => setTimeout(r, 2_300)));
    await rounds(8);
    const row = w.engine.read().list<EngineDraft>("draft")[0]!;
    expect(row).toBeDefined();
    await act(async () => { expect(await w.now().discardDraftRow(row.id, row, true)).toMatchObject({ kind: "applied" }); });
    await rounds(8);
    expect(w.engine.read().list("draft")).toHaveLength(0);
    await act(async () => w.now().openReply("m1"));
    await rounds(8);
    expect(replyText()).toBe("");
    expect(screen.queryByRole("button", { name: W.draft.yours })).toBeNull();
    await unmountWritings();
    resetComposerForTest();
    await keepQuoteEditAfterRemoteDiscard();
  });

  it.each([
    ["Your text", "yours", "noon ok"],
    ["the draft's tab", "draft", "third draft"],
  ] as const)(
    "after Draft, Draft again, a tab switch and Draft again, a Send from %s sends exactly its words",
    async (_name, tab, words) => {
      const d = serial();
      const w = await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
      await write(W.reply.text, "noon ok");
      await press(W.draft.fromText);
      await press(W.draft.again);
      await press(W.draft.yours, 4);
      expect(replyText()).toBe("noon ok");
      await press(W.draft.draft, 4);
      expect(replyText()).toBe("second draft");
      await press(W.draft.again);
      expect(replyText()).toBe("third draft");
      // Every purchase was made of the person's own words, never of a draft.
      expect(d.asked.map((a) => a.body)).toEqual([
        { text: "noon ok", inReplyToMessageId: "m1", proposalOnly: true },
        { text: "noon ok", inReplyToMessageId: "m1", proposalOnly: true },
        { text: "noon ok", inReplyToMessageId: "m1", proposalOnly: true },
      ]);
      if (tab === "yours") await press(W.draft.yours, 4);
      expect(replyText()).toBe(words);
      await act(async () => {
        fireEvent.click(sendButton());
      });
      await rounds(10);
      expect(sends(w)).toHaveLength(1);
      expect(sends(w)[0]!.body).toBe(words);
    },
  );
});

/** The reply on `id` again, the one open closed first. */
const reopen = async (w: WritingWorld, id: string): Promise<void> => {
  await act(async () => w.now().closeReply());
  await rounds(6);
  await act(async () => w.now().openReply(id));
  await rounds(8);
};
/** The draft control's label as drawn, of those named. */
const drawnOf = (labels: readonly string[]): string[] =>
  labels.filter((l) => screen.queryByRole("button", { name: l }) !== null);

describe("the person's own text is kept per letter: a draft on another letter between", () => {
  it("a draft on another letter over no words leaves this reply's own text one tab away", async () => {
    const d = serial();
    const w = await open("reply", [message("m1"), message("m2")], ["m1", "m2"], { draftWire: d.wire });
    await write(W.reply.text, "noon ok");
    await press(W.draft.fromText);
    expect(replyText()).toBe("first draft");
    expect(screen.queryByRole("button", { name: W.draft.yours })).not.toBeNull();
    await reopen(w, "m2");
    expect(replyText()).toBe("");
    await press(W.draft.verb);
    expect(replyText()).toBe("second draft");
    await reopen(w, "m1");
    expect(replyText()).toBe("first draft");
    expect(screen.queryByRole("button", { name: W.draft.yours })).not.toBeNull();
  });

  it("a draft over typed words on another letter leaves this reply's own text one tab away", async () => {
    const d = serial();
    const w = await open("reply", [message("m1"), message("m2")], ["m1", "m2"], { draftWire: d.wire });
    await write(W.reply.text, "noon ok");
    await press(W.draft.fromText);
    await reopen(w, "m2");
    await write(W.reply.text, "thanks");
    await press(W.draft.fromText);
    expect(replyText()).toBe("second draft");
    await reopen(w, "m1");
    expect(screen.queryByRole("button", { name: W.draft.yours })).not.toBeNull();
  });

  it("back on the first letter Draft again buys a draft of the person's words, and a Send from Your text carries them", async () => {
    const d = serial();
    const w = await open("reply", [message("m1"), message("m2")], ["m1", "m2"], { draftWire: d.wire });
    await write(W.reply.text, "noon ok");
    await press(W.draft.fromText);
    await reopen(w, "m2");
    await press(W.draft.verb);
    await reopen(w, "m1");
    const label = drawnOf([W.draft.again, W.draft.fromText, W.draft.verb])[0]!;
    await press(label);
    expect(replyText()).toBe("third draft");
    await press(W.draft.yours, 4);
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(10);
    expect(sends(w)).toHaveLength(1);
    expect({ pressed: label, purchase: d.asked[2]?.body ?? d.asked[2]?.kind, sent: sends(w)[0]!.body }).toEqual({
      pressed: W.draft.again,
      purchase: { text: "noon ok", inReplyToMessageId: "m1", proposalOnly: true },
      sent: "noon ok",
    });
  });

  it("the same where the host has no door for drafting from the person's words: Your text never holds the model's", async () => {
    const d = serial("none");
    const w = await open("reply", [message("m1"), message("m2")], ["m1", "m2"], { draftWire: d.wire });
    await write(W.reply.text, "noon ok");
    await press(W.draft.verb);
    expect(replyText()).toBe("first draft");
    await reopen(w, "m2");
    await press(W.draft.verb);
    await reopen(w, "m1");
    const label = drawnOf([W.draft.again, W.draft.verb])[0]!;
    await press(label);
    expect(replyText()).toBe("third draft");
    await press(W.draft.yours, 4);
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(10);
    expect({ pressed: label, sent: sends(w)[0]?.body }).toEqual({ pressed: W.draft.again, sent: "noon ok" });
  });

  it.each([
    ["Your text", "yours", ["see you friday", "noon ok", "second draft"]],
    ["the draft's tab", "draft", ["third draft", "fourth draft", "second draft"]],
  ] as const)(
    "three letters, drafts bought in turn with a letter switch between: a Send from %s carries each letter's own words",
    async (_name, tab, sent) => {
      const d = serial();
      const three = [message("m1"), message("m2"), message("m3")];
      const w = await open("reply", three, ["m1", "m2", "m3"], { draftWire: d.wire });
      await write(W.reply.text, "noon ok");
      await press(W.draft.fromText);
      await reopen(w, "m2");
      await press(W.draft.verb);
      expect(screen.queryByRole("button", { name: W.draft.yours })).toBeNull();
      await reopen(w, "m3");
      await write(W.reply.text, "see you friday");
      await press(W.draft.fromText);
      await reopen(w, "m1");
      expect(replyText()).toBe("first draft");
      await press(W.draft.again);
      expect(replyText()).toBe("fourth draft");
      // Every purchase was made of exactly the words its letter's person typed, or of none.
      expect(d.asked.map((a) => a.body ?? `${a.kind} ${a.messageId}`)).toEqual([
        { text: "noon ok", inReplyToMessageId: "m1", proposalOnly: true },
        "reply m2",
        { text: "see you friday", inReplyToMessageId: "m3", proposalOnly: true },
        { text: "noon ok", inReplyToMessageId: "m1", proposalOnly: true },
      ]);
      for (const id of ["m3", "m1", "m2"]) {
        await reopen(w, id);
        if (id !== "m2" && tab === "yours") await press(W.draft.yours, 4);
        if (id === "m2") expect({ shown: replyText(), yours: screen.queryByRole("button", { name: W.draft.yours }) }).toEqual({
          shown: "second draft", yours: null,
        });
        await act(async () => {
          fireEvent.click(sendButton());
        });
        await rounds(10);
      }
      expect(sends(w).map((s) => s.body)).toEqual(sent);
    },
  );
});

describe("the person's own text: a draft over no words, and a discard", () => {
  it("a plain draft into an empty reply: the control over it reads Draft again, never Draft from your text", async () => {
    const d = serial();
    await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
    await press(W.draft.verb);
    expect(replyText()).toBe("first draft");
    expect(drawnOf([W.draft.again, W.draft.fromText, W.draft.verb])).toEqual([W.draft.again]);
    await unmountWritings();
    resetComposerForTest();

    // Older generated drafts represented the blank line with an empty paragraph.
    const older = serial();
    older.wire.read = async () => ({
      body: "Hello,\n\nFriday works.",
      html: '<p style="margin:0">Hello,</p><p style="margin:0"></p><p style="margin:0">Friday works.</p>',
    });
    const legacy = await open("reply", [message("m1")], ["m1"], {
      draftWire: older.wire, scope: "older-draft", signatures: { mb1: "Pat\nWorkshop" },
    });
    await press(W.draft.verb);
    expect(replyText().split("\n")).toEqual(["Hello,", "", "Friday works."]);
    await press(W.send);
    expect(sends(legacy)[0]?.body).toBe("Hello,\n\nFriday works.\n\nPat\nWorkshop");
    expect(sends(legacy)[0]?.html).toMatch(/Hello,<br\s*\/?><br\s*\/?>Friday works\.<\/p><p>Pat<br>Workshop<\/p>/);
    await unmountWritings();
    resetComposerForTest();

    const row = { ...replyDraft("saved-draft", "m1", "Hello,\n\nFriday works."),
      html: "<p>Hello,</p><p></p><p>Friday works.</p>", rationale: "Drafted from the conversation",
    };
    const reopened = await mountWriting({
      messages: [message("m1")], drafts: [row], hash: "#/ohbox", sheet: ["m1"], scope: "saved-draft",
    });
    await act(async () => reopened.now().openDraft(row));
    await rounds(6);
    expect(replyText().split("\n")).toEqual(["Hello,", "", "Friday works."]);
    await press(W.send);
    expect(sends(reopened)[0]?.body).toBe(row.body);
    expect(sends(reopened)[0]?.html).toMatch(/Hello,<br\s*\/?><br\s*\/?>Friday works\.<\/p>/);
  });

  it("...pressed, it is a plain draft again and Your text never holds the model's words", async () => {
    const d = serial();
    await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
    await press(W.draft.verb);
    const label = drawnOf([W.draft.again, W.draft.fromText, W.draft.verb])[0]!;
    await press(label);
    const yours = screen.queryByRole("button", { name: W.draft.yours });
    expect({ pressed: label, asked: d.asked.map((a) => a.kind), tabs: yours !== null, shown: replyText() }).toEqual({
      pressed: W.draft.again,
      asked: ["reply", "reply"],
      tabs: false,
      shown: "second draft",
    });
  });

  it("a reply discarded while its draft is out does not bring the discarded words back as Your text", async () => {
    const d = serial();
    const w = await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
    await write(W.reply.text, "noon ok");
    let release = (): void => undefined;
    d.state.gate = new Promise((r) => (release = r));
    await pressDraft(W.draft.fromText);
    await act(async () => {
      fireEvent.click(within(screen.getByRole("toolbar", { name: W.verbs })).getByRole("button", { name: W.discard }));
    });
    await rounds(6);
    expect(w.replyTo()).toBeNull();
    await act(async () => release());
    await rounds(12);
    const shown = screen.queryByRole("textbox", { name: W.reply.text }) === null ? null : replyText();
    expect({ shown, yours: screen.queryByRole("button", { name: W.draft.yours }) !== null }).toEqual({
      shown: null,
      yours: false,
    });
    expect(w.replyTo()).toBeNull();
    expect(w.engine.read().list("draft")).toHaveLength(0);
    await unmountWritings();
    resetComposerForTest();
    await lateProposalAfterSavedReplyDiscard("from Drafts");
    await unmountWritings();
    resetComposerForTest();
    await lateProposalAfterSavedReplyDiscard("elsewhere");
    await unmountWritings();
    resetComposerForTest();
    await discardedReplyIgnoresLateRead();
  });

  it("Discard, then its Undo: the reply comes back with its draft and Your text one tab away", async () => {
    const d = serial();
    const w = await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
    await write(W.reply.text, "noon ok");
    await press(W.draft.fromText);
    await act(async () => {
      fireEvent.click(within(screen.getByRole("toolbar", { name: W.verbs })).getByRole("button", { name: W.discard }));
    });
    await rounds(6);
    const said = w.reports.find((r) => r.message === en.compose.toastDiscard);
    await act(async () => said!.options!.onAction!());
    await rounds(6);
    expect({ shown: replyText(), yours: screen.queryByRole("button", { name: W.draft.yours }) !== null }).toEqual({
      shown: "first draft",
      yours: true,
    });
    await press(W.draft.yours, 4);
    expect(replyText()).toBe("noon ok");
  });

  it("Discard while its draft is out, then the Undo before it lands: the words put back stay one tab away", async () => {
    const d = serial();
    const w = await open("reply", [message("m1")], ["m1"], { draftWire: d.wire });
    await write(W.reply.text, "noon ok");
    let release = (): void => undefined;
    d.state.gate = new Promise((r) => (release = r));
    await pressDraft(W.draft.fromText);
    await act(async () => {
      fireEvent.click(within(screen.getByRole("toolbar", { name: W.verbs })).getByRole("button", { name: W.discard }));
    });
    await rounds(6);
    const closed = w.replyTo() === null;
    const said = w.reports.find((r) => r.message === en.compose.toastDiscard);
    await act(async () => said!.options!.onAction!());
    await rounds(6);
    const undone = replyText();
    await act(async () => release());
    await rounds(12);
    const shown = replyText();
    const yours = screen.queryByRole("button", { name: W.draft.yours }) !== null;
    if (yours) await press(W.draft.yours, 4);
    expect({ closed, undone, shown, yours, own: yours ? replyText() : null }).toEqual({
      closed: true,
      undone: "noon ok",
      shown: "first draft",
      yours: true,
      own: "noon ok",
    });
    expect(d.asked.map((a) => a.body)).toEqual([{ text: "noon ok", inReplyToMessageId: "m1", proposalOnly: true }]);
  });

  it("an earlier send of the letter settling after another of its drafts was opened lets go none of that draft's words", async () => {
    const d = serial();
    const first = replyDraft("r-first", "m1", "The first answer");
    const second = { ...replyDraft("r-second", "m1", "A second answer"), updatedAt: "2026-09-27T08:41:00.000Z" };
    const w = await mountWriting({
      messages: [message("m1")], drafts: [first, second], hash: "#/ohbox", sheet: ["m1"], draftWire: d.wire,
    });
    await act(async () => w.now().openDraft(first));
    await rounds(8);
    expect(replyText()).toBe("The first answer");
    let sent = (): void => undefined;
    w.sendGate.wait = new Promise((r) => (sent = r));
    await act(async () => {
      fireEvent.click(sendButton());
    });
    await rounds(6);
    await act(async () => w.now().openDraft(second));
    await rounds(8);
    expect(replyText()).toBe("A second answer");
    let release = (): void => undefined;
    d.state.gate = new Promise((r) => (release = r));
    await pressDraft(W.draft.fromText);
    // The first send settles (past its sent beat) while the second row's draft is out.
    await act(async () => sent());
    await rounds(180);
    await act(async () => release());
    await rounds(12);
    const yours = screen.queryByRole("button", { name: W.draft.yours }) !== null;
    if (yours) await press(W.draft.yours, 4);
    expect({
      sent: sends(w).map((s) => s.body),
      asked: d.asked.map((a) => a.body),
      yours,
      own: yours ? replyText() : null,
    }).toEqual({
      sent: ["The first answer"],
      asked: [{ text: "A second answer", inReplyToMessageId: "m1", proposalOnly: true }],
      yours: true,
      own: "A second answer",
    });

    // This reply's own Send ends an outstanding proposal for it.
    const pending = Promise.withResolvers<void>();
    d.state.gate = pending.promise;
    await pressDraft(W.draft.fromText);
    await rounds(4);
    expect(d.asked).toHaveLength(2);
    await act(async () => { fireEvent.click(sendButton()); });
    await rounds(180);
    expect(sends(w).map((s) => s.body)).toEqual(["The first answer", "A second answer"]);
    expect(w.replyTo()).toBeNull();
    await act(async () => { pending.resolve(); });
    await rounds(12);
    expect(w.replyTo()).toBeNull();
    expect(screen.queryByRole("textbox", { name: W.reply.text })).toBeNull();
  });
});

describe("the reply's signature, off with its Undo", () => {
  it("taking the signature off a reply says so with Undo, and Undo writes it back as it was written", async () => {
    const w = await mountWriting({
      messages: [message("m1")],
      hash: "#/ohbox",
      sheet: ["m1"],
      signatures: { mb1: "Lena\nMakers Fest" },
    });
    await act(async () => w.now().openReply("m1"));
    await rounds(6);
    // Folded, it is one line: its name and its first words, and no field.
    expect(screen.queryByRole("textbox", { name: W.signature.label })).toBeNull();
    expect(screen.getByText("Lena · Makers Fest")).toBeTruthy();
    await openSignature();
    expect((screen.getByRole("textbox", { name: W.signature.label }) as HTMLElement).textContent).toBe("Lena\nMakers Fest");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.signature.remove }));
    });
    await rounds(2);
    expect(w.now().replySig).toEqual({ kind: "removed" });
    const said = w.reports.find((r) => r.message === en.compose.signatureRemoved);
    expect(said?.options?.action).toBe(en.ohbox.undo);
    expect(said?.options?.duration).toBe(UNDO_MS);
    await act(async () => said!.options!.onAction!());
    await rounds(4);
    await openSignature();
    const back = screen.getByRole("textbox", { name: W.signature.label });
    expect(back.textContent).toBe("Lena\nMakers Fest");
    await unmountWritings();
    resetComposerForTest();

    const signed = await mountWriting({
      messages: [message("m1")],
      hash: "#/ohbox",
      sheet: ["m1"],
      scope: "formatted-signature",
      signatures: { mb1: "Pat\n\nWorkshop" },
      signaturesHtml: { mb1: "<p><strong>Pat</strong></p><p></p><p>Workshop</p>" },
    });
    await act(async () => signed.now().openReply("m1"));
    await rounds(6);
    await openSignature();
    /* A formatted signature opens as its words, its empty line kept as it was written. */
    const box = await screen.findByRole("textbox", { name: W.signature.label });
    expect(box.textContent!.split("\n")).toEqual(["Pat", "", "Workshop"]);
  });

  it("the Undo of one reply's removal does not touch another reply opened after it", async () => {
    const w = await mountWriting({
      messages: [message("m1"), message("m2")],
      hash: "#/ohbox",
      sheet: ["m1", "m2"],
      signatures: { mb1: "Lena\nMakers Fest" },
    });
    await act(async () => w.now().openReply("m1"));
    await rounds(6);
    await openSignature();
    const signed = screen.getByRole("textbox", { name: W.signature.label }) as HTMLElement;
    await act(async () => {
      signed.focus();
      signed.textContent = "The first reply's own words";
      fireEvent.input(signed);
    });
    await rounds(2);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: W.signature.remove }));
    });
    await rounds(2);
    const said = w.reports.find((r) => r.message === en.compose.signatureRemoved);
    // Within the undo window the composition answers a different letter instead.
    await act(async () => w.now().openReply("m2"));
    await rounds(6);
    await act(async () => said!.options!.onAction!());
    await rounds(4);
    expect(w.now().replySig).toEqual({ kind: "following" });
    await openSignature();
    expect((screen.getByRole("textbox", { name: W.signature.label }) as HTMLElement).textContent).toBe("Lena\nMakers Fest");
  });
});

async function unsavedVersionSwitchSurvivesAnotherTab(): Promise<void> {
  const scope = "reply-review-shared-version";
  const row = {
    ...replyDraft("reply-row", "m1", "Generated version."),
    contentRevision: "persisted",
    replyAlternate: { shown: "draft" as const, text: "Authored version.", html: "" },
  };
  const world = await mountWriting({ messages: [message("m1")], drafts: [row], hash: "#/ohbox",
    sheet: ["m1"], scope, draftWire: serial().wire });
  const yours = { text: "Authored version.", html: "" };
  const draft = { text: "Generated version.", html: "" };
  // Shared scratch after a switch in the first tab, before its account save lands.
  writeReplyDraft("m1", yours, scope);
  writeReplyMeta("m1", {
    row: { id: row.id, at: row.updatedAt, rev: row.contentRevision },
    recovery: { draftVersions: { yours, draft, shown: "yours" } },
  }, scope);
  await act(async () => world.now().openReply("m1"));
  await rounds(8);
  expect(world.now().replyBody.text).toBe("Authored version.");
  const tabs = world.now().draftReplyChrome?.control.own.get("m1");
  expect(tabs && [tabs.shown, tabs.yours.text, tabs.draft.text]).toEqual(["yours", "Authored version.", "Generated version."]);
}

async function keptReplyReopensAfterErasure(): Promise<void> {
  const row: EngineDraft = {
    ...replyDraft("reply-row", "m1", "Generated version."),
    inReplyToMessageId: null,
    replyAlternate: { shown: "draft", text: "Authored version.", html: "<p><strong>Authored version.</strong></p>" },
  };
  const world = await mountWriting({ drafts: [row], view: true, scope: "kept-draft-fresh-browser", draftWire: serial().wire });
  await act(async () => world.now().openDraft(row));
  await rounds(8);
  expect(world.now().compose.body).toBe("Generated version.");
  await screen.findByRole("button", { name: W.draft.yours });
  await press(W.draft.yours);
  expect(world.now().compose.body).toBe("Authored version.");
  expect(world.now().compose.html).toContain("<strong>Authored version.</strong>");
}

async function wordsTypedDuringProposalStayVisible(): Promise<void> {
  const response = Promise.withResolvers<void>();
  const run = serial();
  run.state.gate = response.promise;
  const world = await mountWriting({
    messages: [message("m1")], hash: "#/ohbox", sheet: ["m1"], draftWire: run.wire,
  });
  await act(async () => world.now().openReply("m1"));
  await rounds(6);
  await write(W.reply.text, "Authored version.");
  await pressDraft(W.draft.fromText);
  await write(W.reply.text, "Authored version with a new sentence.");
  await act(async () => response.resolve());
  await rounds(8);
  expect(world.now().replyBody.text).toBe("Authored version with a new sentence.");
  await press(W.draft.draft);
  expect(world.now().replyBody.text).toBe("first draft");
  await press(W.draft.yours);
  expect(world.now().replyBody.text).toBe("Authored version with a new sentence.");
}

async function lateProposalAfterSavedReplyDiscard(where: "from Drafts" | "elsewhere"): Promise<void> {
  const response = Promise.withResolvers<void>();
  const run = serial();
  run.state.gate = response.promise;
  const row = replyDraft("reply-row", "m1", "Authored version.");
  const world = await mountWriting({
    messages: [message("m1")], drafts: [row], hash: "#/ohbox", sheet: ["m1"], draftWire: run.wire,
  });
  await act(async () => world.now().openReply("m1"));
  await rounds(6);
  await pressDraft(W.draft.fromText);
  await act(async () => {
    if (where === "from Drafts") {
      expect(await world.now().discardDraftRow(row.id, row, true)).toMatchObject({ kind: "applied" });
    } else {
      await world.engine.mutate({ kind: "draft_discard", draftId: row.id });
    }
  });
  await rounds(8);
  expect(world.replyTo()).toBeNull();
  await act(async () => response.resolve());
  await rounds(8);
  expect(world.replyTo()).toBeNull();
  expect(world.engine.read().list("draft")).toHaveLength(0);
}

async function discardedReplyIgnoresLateRead() {
  const scope = "review-delayed-discard";
  const known = replyDraft("delayed-discard", "m1", "Proposal on the server.");
  const withheld: EngineDraft = { ...known, body: null, html: null, bodyOmitted: "over_page_budget" };
  const world = await mountWriting({ messages: [message("m1")], drafts: [known],
    hash: "#/ohbox", sheet: ["m1"], scope, draftWire: serial().wire });
  await act(async () => world.now().openReply("m1"));
  await rounds(8);
  expect(world.replyTo()).toBe("m1");
  const body = Promise.withResolvers<{ body: string; html: string; replyAlternate: NonNullable<EngineDraft["replyAlternate"]> }>();
  const read = vi.spyOn(world.engine, "readDraftBody").mockImplementation(() => body.promise);
  // The mirror now carries the bounded sync page. Keep its sequence ahead of the earlier row.
  await act(async () => { await storeWith([], [withheld], world.engine.store); });
  await act(async () => world.now().openDraft(withheld));
  expect(read).toHaveBeenCalledWith(withheld.id);
  await act(async () => { await world.engine.mutate({ kind: "draft_discard", draftId: withheld.id }); });
  await rounds(8);
  expect(world.engine.read().list("draft")).toHaveLength(0);
  expect(world.replyTo()).toBeNull();
  await act(async () => body.resolve({
    body: "Proposal on the server.", html: "",
    replyAlternate: { shown: "draft", text: "My discarded words.", html: "" },
  }));
  await rounds(8);
  const scratch = Array.from({ length: localStorage.length }, (_, i) => localStorage.getItem(localStorage.key(i)!));
  expect({ reply: world.replyTo(), composer: world.now().compose.body,
    hasDiscardedWords: scratch.some((s) => s?.includes("My discarded words.")) })
    .toEqual({ reply: null, composer: "", hasDiscardedWords: false });
}

async function identicalProposalsKeepBothAuthors() {
  const scope = "review-identical-proposals";
  const row = {
    ...replyDraft("other-tab-draft", "m1", "I can make it."),
    replyAlternate: { shown: "draft" as const, text: "The other tab's authored version.", html: "" },
  };
  const yours = { text: "The first tab's unsaved authored words.", html: "" };
  const draft = { text: "I can make it.", html: "" };
  const world = await mountWriting({ messages: [message("m1")], drafts: [row],
    hash: "#/ohbox", sheet: ["m1"], scope, draftWire: serial().wire });
  expect(writeReplyDraft("m1", draft, scope, { shown: "draft", yours, draft })).toBe(true);
  await act(async () => world.now().openReply("m1"));
  await rounds(8);
  expect(world.now().replyBody.text).toBe(draft.text);
  const savedWords = Array.from({ length: localStorage.length }, (_, i) => localStorage.getItem(localStorage.key(i)!));
  const activeAlternate = world.now().draftReplyChrome?.control.own.get("m1")?.yours.text;
  expect([activeAlternate, ...savedWords].some((words) => words?.includes(yours.text))).toBe(true);
  expect(activeAlternate).toContain("The other tab's authored version.");
  await act(async () => new Promise((resolve) => setTimeout(resolve, 2_300)));
  const saved = world.engine.read().list<EngineDraft>("draft");
  expect(saved).toHaveLength(1);
  expect(saved[0]?.replyAlternate?.text).toContain(yours.text);
  expect(saved[0]?.replyAlternate?.text).toContain("The other tab's authored version.");
}

async function keepOneCopyOfAuthoredWords(): Promise<void> {
  const scope = "reply-normalized-paragraph";
  const words = "Please save one map for the team.";
  const proposal = { text: "The team will have a map.", html: "" };
  const row = {
    ...replyDraft("same-authored-words", "m1", proposal.text),
    replyAlternate: {
      shown: "draft" as const, text: words,
      html: '<p style="margin:0"><strong>' + words + '</strong></p>',
    },
  };
  const world = await mountWriting({
    messages: [message("m1")], drafts: [row], hash: "#/ohbox", sheet: ["m1"], scope, draftWire: serial().wire,
  });
  writeReplyDraft("m1", proposal, scope, {
    shown: "draft", yours: { text: words, html: '<p><strong>' + words + '</strong></p>' }, draft: proposal,
  });
  await act(async () => world.now().openReply("m1"));
  await rounds(8);
  const authored = world.now().draftReplyChrome?.control.own.get("m1")?.yours;
  expect(authored?.text).toBe(words);
  expect(authored?.html).toContain("<strong>");
}

async function keepQuoteEditAfterRemoteDiscard(): Promise<void> {
  const scope = "reply-ended-with-quote-edit";
  const row = {
    ...replyDraft("discarded-by-other-tab", "m1", "first draft"),
    replyAlternate: { shown: "draft" as const, text: "Earlier authored reply.", html: "" },
  };
  const world = await mountWriting({
    messages: [message("m1")], drafts: [row], hash: "#/ohbox", sheet: ["m1"], scope, draftWire: serial().wire,
  });
  await act(async () => world.now().openReply("m1"));
  await rounds(8);
  expect(world.now().replyBody.text).toBe("first draft");
  await press(W.draft.yours, 4);
  const editor = (await screen.findByRole("textbox", { name: W.reply.text }) as HTMLElement & { editor: TiptapEditor }).editor;
  const edited = "A new note in quoted history.";
  await act(async () => {
    editor.commands.setContent('<p>Earlier authored reply.</p><blockquote data-quoted-history="edited"><p>' + edited + '</p></blockquote>', { emitUpdate: true });
  });
  await rounds(4);
  await press(W.draft.draft, 4);
  expect(world.now().replyBody.text).toBe("first draft");
  expect(world.now().draftReplyChrome?.control.own.get("m1")?.yours.html).toContain(edited);
  await act(async () => { await world.engine.mutate({ kind: "draft_discard", draftId: row.id }); });
  await rounds(8);
  expect(world.now().replyBody.html).toContain(edited);
  expect(screen.queryByRole("button", { name: W.draft.yours })).toBeNull();
  await act(async () => { await world.now().closeReply(); });
  await rounds(12);
  const writes = world.sent.flatMap((mutation) => mutation.kind === "draft_save"
    ? [{ row: mutation.draftId, body: mutation.body, html: mutation.html }] : []);
  expect(writes).toEqual([{ row: null, body: expect.stringContaining("Earlier authored reply."), html: expect.stringContaining(edited) }]);
  const drafts = world.engine.read().list<EngineDraft>("draft");
  expect(drafts).toHaveLength(1);
  expect(drafts[0]?.body).toContain("Earlier authored reply.");
  await act(async () => { await world.now().openReply("m1"); });
  await rounds(8);
  expect(world.now().replyBody.html).toContain(edited);
}

/**
 * A reply the server refused and that is opened again carries its signature once: the press sealed
 * it into the row's words and the route's save wrote them, and the note the refusal left — which
 * knows the version it pressed — has them taken off again at the opening.
 */
describe("a refused reply", () => {
  it("opened again carries its signature once", async () => {
    const row: EngineDraft = {
      ...replyDraft("r-refused", "m1", "The answer."),
      contentRevision: "the words as written",
    };
    const options = {
      messages: [message("m1")],
      hash: "#/ohbox",
      sheet: ["m1"],
      signatures: { mb1: "Lena\nMakers Fest" },
    };
    const first = await mountWriting({ ...options, drafts: [row] });
    await act(async () => first.now().openDraft(row));
    await rounds(6);
    expect(first.now().replyBody.text).toBe("The answer.");
    Object.assign(first.refuseSend, { on: true, code: "mailbox_disabled" });
    await act(async () => { fireEvent.click(sendButton()); });
    await rounds(10);
    expect(sends(first).at(-1)?.body).toBe("The answer.\n\nLena\nMakers Fest");
    // The route's save wrote the press's words before the refusal.
    await act(async () => {
      await first.store.applyChanges([{
        type: "draft", op: "update", id: row.id, seq: 1000, updatedAt: "2026-09-27T09:00:00.000Z",
        entity: {
          ...replyDraft(row.id, "m1", "The answer.\n\nLena\nMakers Fest"),
          contentRevision: "the words as pressed",
        },
      }] as never);
    });
    await rounds(4);
    await first.unmount();
    /* A new window over the same account, as a restart after the sync brings the row back: the
       standing note reviews the row's new words, and its version is theirs now. */
    const w = await mountWriting({ ...options, store: first.store });
    const pressed = w.engine.read().get<EngineDraft>("draft", row.id);
    expect(pressed?.body).toBe("The answer.\n\nLena\nMakers Fest");
    await act(async () => w.now().openDraft(pressed!));
    await rounds(6);
    expect(w.now().replyBody.text).toBe("The answer.");
    await act(async () => { fireEvent.click(sendButton()); });
    await rounds(10);
    expect(sends(w).at(-1)?.body).toBe("The answer.\n\nLena\nMakers Fest");
  });
});

it("counts both files a restored reply gets back before the screen has drawn the first, and sends them", async () => {
  const names = ["one.pdf", "two.pdf"];
  writeReplyMeta("m1", { recovery: { missingAttachmentNames: names, holdMissingAttachments: true } }, "acc-1");
  const w = await mountWriting({ messages: [message("m1")], hash: "#/ohbox" });
  await act(async () => w.now().openReply("m1"));
  await rounds(5);
  expect(w.now().missingReplyFiles).toEqual(names);
  const files = names.map((filename) => ({ filename, contentType: "application/pdf", contentBase64: "b2xk" }));
  await act(async () => {
    w.now().setReplyAttachments(files.slice(0, 1));
    w.now().setReplyAttachments(files);
    w.now().sendReply("m1");
  });
  await rounds(6);
  expect(w.now().missingReplyFiles).toEqual([]);
  await waitFor(() => sends(w).length === 1, "the reply left");
  expect(sends(w)[0]).toMatchObject({ attachments: files });
});
