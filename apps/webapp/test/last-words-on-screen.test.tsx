/** @vitest-environment jsdom */
/**
 * THE LAST WORDS ON SCREEN END IN ONE DRAFT, over a server two devices share and a line that loses answers.
 * The engine's rule is `test/last-words-are-kept.test.ts`; this is what both editors do with it: they never
 * make a second draft of a letter, except beside another device's version, and then exactly one, which later
 * words go on into. Mutations: a kept draft not taken by the editor that wrote it, or not after a reload → the
 * phone's cases red; an unanswered save replaced instead of asked again → the lost answers red; a save of a
 * letter sent elsewhere ended silent → "sent from the phone" red.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EngineDraft } from "@ohmail/wire";
import { AUTOSAVE_DELAY_MS } from "@ohmail/app-logic/writing/compose-autosave";
import { typeInto } from "./fixtures/rich-editor-driver";
import { settleEditor } from "./_first-paint.js";
import { readComposeRow, resetComposerForTest } from "@ohmail/app-logic/writing/compose";
import {
  act, DraftServer, message, mountShell, press, replySurface, stubDom, unmountAll, waitFor, type DraftShell,
} from "./_draft-shell.js";

beforeAll(async () => { await import("./_mail-shell.js"); }, 90_000);
beforeEach(() => { window.localStorage.clear(); window.sessionStorage.clear(); window.location.hash = "#/ohbox"; stubDom(); });
afterEach(async () => { await unmountAll(); resetComposerForTest(); });

const rounds = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
};
const key = async (k: string): Promise<void> => {
  await act(async () => { (document.activeElement ?? document).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });
  await settleEditor();
};
const field = async (selector: string, value: string): Promise<void> => {
  const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")!.set!;
  await act(async () => { set.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
};
const letterText = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="textbox"][aria-label="Message"]');
const surface = (s: DraftShell): HTMLElement | null => letterText() ?? replySurface(s.el);

/** The two editors: how each is opened, and how a reload comes back to it. */
const EDITORS = {
  "a letter": {
    open: async () => {
      await key("c");
      await waitFor(() => letterText() !== null, "the composer");
      await field('[role="combobox"][aria-label="To"]', "lena@example.invalid, ");
      await field('textarea[aria-label="Subject"]', "Plans");
    },
    // Its own address: the key "c" would start a new letter.
    again: async () => {
      await act(async () => { window.location.hash = "#/compose"; });
      await waitFor(() => letterText()?.textContent === "One. Two.", "the letter again");
    },
  },
  "a reply": {
    open: async (s: DraftShell) => {
      const row = (): HTMLElement | null => s.el.querySelector<HTMLElement>(`section[aria-label="Messages"] .oh-row[data-id='m1']`);
      await waitFor(() => row() !== null, "the row");
      await press(row(), "the row");
      await key("r");
      await waitFor(() => replySurface(s.el) !== null, "the reply editor");
    },
    again: async (s: DraftShell): Promise<void> => { await EDITORS["a reply"].open(s); },
  },
} as const;

const mount = (server: DraftServer, store?: DraftShell["store"]): Promise<DraftShell> =>
  mountShell("#/ohbox", [message("m1"), message("m2")], [], { server, ...(store !== undefined ? { store } : {}) } as Parameters<typeof mountShell>[3]);
/** Typed, and the pause after it over. */
async function write(s: DraftShell, words: string): Promise<void> {
  await act(async () => { typeInto(surface(s)! as never, words); });
  await settleEditor();
  await rounds(Math.ceil((AUTOSAVE_DELAY_MS + 500) / 25));
}
async function online(s: DraftShell): Promise<void> {
  s.offline.on = false;
  await act(async () => { window.dispatchEvent(new Event("online")); });
  await rounds(10);
  await act(async () => { await s.engine.flushPending(); await s.engine.syncOnce(); });
  await rounds(30);
}
const held = (server: DraftServer): string[] => [...server.rows.values()].filter((d) => d.status === "draft").map((d) => d.body ?? "").sort();
/** The drafts the account ends with: waited for, since a slow machine saves a pause later, and then seen to stay. */
async function ends(server: DraftServer, want: string[], why?: string): Promise<void> {
  for (let i = 0; i < 60 && JSON.stringify(held(server)) !== JSON.stringify(want); i++) await rounds(10);
  await rounds(20);
  expect(held(server), why).toEqual(want);
}
const theRow = (server: DraftServer): EngineDraft => [...server.rows.values()].find((d) => d.status === "draft")!;
const phoneEdits = (server: DraftServer): void => {
  const d = theRow(server);
  server.answer({ kind: "draft_save", draftId: d.id, subject: d.subject, body: "From the phone.", to: d.to, cc: [], bcc: [], ifContentRevision: d.contentRevision! });
};
const phoneSends = (server: DraftServer): void => {
  const d = theRow(server);
  server.answer({ kind: "mail_send", draftId: d.id, inReplyTo: d.inReplyToMessageId ?? null, subject: d.subject, body: d.body ?? "", to: d.to });
};

describe.each(Object.keys(EDITORS) as (keyof typeof EDITORS)[])("%s", (name) => {
  const editor = EDITORS[name];

  it("two answers lost, then typed back to the first words: one draft, with those", async () => {
    const server = new DraftServer();
    const s = await mount(server);
    await editor.open(s);
    server.saveAnswers.push("lost");
    await write(s, "One.");
    await ends(server, ["One."], "the precondition: the first save was carried out");
    server.saveAnswers.push("heard", "lost");
    await write(s, "One. Two.");
    await ends(server, ["One. Two."], "the precondition: the second was carried out too");
    await write(s, "One.");
    await online(s);
    await ends(server, ["One."]);
    await write(s, "One. Three.");
    await ends(server, ["One. Three."], "later words made another draft");
  }, 90_000);

  it("the first answer lost, the phone edits the draft while later words wait: both versions, and never a third", async () => {
    const server = new DraftServer();
    const s = await mount(server);
    await editor.open(s);
    server.saveAnswers.push("lost");
    await write(s, "One.");
    s.offline.on = true;
    await write(s, "One. Two.");
    phoneEdits(server);
    await online(s);
    await ends(server, ["From the phone.", "One. Two."]);
    await write(s, "One. Two. Three.");
    await ends(server, ["From the phone.", "One. Two. Three."], "typing on made a third draft");
  }, 90_000);

  it("the phone edits the draft just before the next pause is saved: both versions, and never a third", async () => {
    const server = new DraftServer();
    const s = await mount(server);
    await editor.open(s);
    server.saveAnswers.push("lost");
    await write(s, "One.");
    phoneEdits(server);
    await write(s, "One. Two.");
    await ends(server, ["From the phone.", "One. Two."], "the later words were refused and dropped");
    await write(s, "One. Two. Three.");
    await ends(server, ["From the phone.", "One. Two. Three."]);
  }, 90_000);

  it("the draft is sent from the phone while later words wait here: they are kept as one new draft", async () => {
    const server = new DraftServer();
    const s = await mount(server);
    await editor.open(s);
    await write(s, "One.");
    s.offline.on = true;
    await write(s, "One. Two.");
    phoneSends(server);
    await online(s);
    await ends(server, ["One. Two."], "words in no letter ended without a sign");
    await write(s, "One. Two. Three.");
    await ends(server, ["One. Two. Three."]);
  }, 90_000);

  it("CONTROL: the phone sends exactly these words: nothing of the letter comes back", async () => {
    const server = new DraftServer();
    const s = await mount(server);
    await editor.open(s);
    server.saveAnswers.push("lost");
    await write(s, "One.");
    phoneSends(server);
    await online(s);
    await ends(server, []);
  }, 90_000);

  it("the same conflict with a reload before the connection is back: both versions, and never a third", async () => {
    const server = new DraftServer();
    const first = await mount(server);
    await editor.open(first);
    await write(first, "One.");
    first.offline.on = true;
    await write(first, "One. Two.");
    phoneEdits(server);
    await unmountAll();
    resetComposerForTest(); stubDom();
    window.location.hash = "#/ohbox";
    const s = await mount(server, first.store);
    await rounds(60);
    await online(s);
    await ends(server, ["From the phone.", "One. Two."]);
    await editor.again(s);
    await write(s, "Typed after the reload.");
    await rounds(60);
    expect(held(server).length, `a third draft: ${held(server).join(" | ")}`).toBe(2);
    expect(held(server)).toContain("Typed after the reload.");
  }, 90_000);
});
