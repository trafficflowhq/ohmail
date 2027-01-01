/** @vitest-environment jsdom */
import type { EngineDraft, EngineMutation } from "@ohmail/wire";
import { QUOTED_HISTORY_ATTRIBUTE } from "@ohmail/app-logic/writing/rich-text";
import { resetComposerForTest } from "@ohmail/app-logic/writing/compose";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, message, stubDom, waitFor } from "./_draft-shell.js";
import { mountWriting, rounds, unmountWritings, type WritingWorld } from "./_write-1-writing.js";

/**
 * A REPLY OR FORWARD OPENS AGAIN AS IT WAS LEFT: its people and the mailbox it is written from. Each case closes the
 * editor (or loses the tab) and opens the same letter again.
 */

const FIRST = "ada@garden.example";
const SECOND = "ben@garden.example";
const LATER = new Date(Date.UTC(2027, 0, 5)).toISOString();

beforeEach(() => {
  window.localStorage.clear();
  stubDom();
});
afterEach(async () => {
  await unmountWritings();
  resetComposerForTest();
});

type Save = Extract<EngineMutation, { kind: "draft_save" }>;
const saves = (w: WritingWorld): Save[] => w.sent.filter((m): m is Save => m.kind === "draft_save");
const saved = async (w: WritingWorld, n: number): Promise<Save> => {
  await waitFor(() => saves(w).length >= n, `save ${n}`, 200);
  await rounds(6);
  return saves(w)[n - 1]!;
};
type Letter = Parameters<typeof message>[1];
const mount = (drafts: EngineDraft[] = [], off?: string, over: Letter = {}): Promise<WritingWorld> =>
  mountWriting({ hash: "#/ohbox", secondMailbox: true, off, sheet: ["m1"], messages: [message("m1", over)], drafts });
const words = (w: WritingWorld, text: string) => act(async () => w.now().onReplyBody({ text, html: "" }));
const people = (w: WritingWorld, to: string) =>
  act(async () => w.now().setReplyEnvelope({ to, cc: "", bcc: "" }));
const close = async (w: WritingWorld): Promise<void> => {
  await act(async () => w.now().closeReply());
  await waitFor(() => w.replyTo() === null, "the editor closed");
  await rounds(6);
};
const forward = async (w: WritingWorld): Promise<void> => {
  await act(async () => w.now().openForward("m1"));
  await waitFor(() => w.replyTo() === "m1", "the forward open");
  await rounds(6);
};
const reply = async (w: WritingWorld, all = false): Promise<void> => {
  await act(async () => w.now().openReply("m1", all));
  await waitFor(() => w.replyTo() === "m1", "the reply open");
  await rounds(6);
};
/** The tab goes at once, with no save of its last moment; the next one finds the drafts and notes there were by then. */
async function lostTab(w: WritingWorld, off?: string, over?: Letter): Promise<WritingWorld> {
  const kept = { ...window.localStorage } as Record<string, string>;
  const drafts = structuredClone(w.store.list<EngineDraft>("draft"));
  await unmountWritings();
  resetComposerForTest();
  window.localStorage.clear();
  for (const [k, v] of Object.entries(kept)) window.localStorage.setItem(k, v);
  return mount(drafts, off, over);
}
/** Whether an unsent letter's people stand in this device's notes. */
const peopleKept = (who = "envelope"): boolean =>
  Object.values({ ...window.localStorage }).some((v) => String(v).includes(who));
const to = (w: WritingWorld): string => w.now().replyEnvelope?.to ?? "";
const undoIn = (w: WritingWorld) =>
  act(async () => w.reports.findLast((r) => r.options?.onAction !== undefined)!.options!.onAction!());

describe("a forward keeps the people it was left with, whether or not it has a note", () => {
  it("the recipient changed after the note was taken out again", async () => {
    const w = await mount();
    await forward(w);
    await people(w, `${FIRST}, `);
    await words(w, "Have a look");
    expect((await saved(w, 1)).to.map((p) => p.address)).toEqual([FIRST]);
    await words(w, "");
    await people(w, `${SECOND}, `);
    expect((await saved(w, 2)).to.map((p) => p.address)).toEqual([SECOND]);
    await close(w);
    await forward(w);
    expect(to(w), "the one taken off came back").toContain(SECOND);
    expect(to(w)).not.toContain(FIRST);
  });

  it("no note was ever written", async () => {
    const w = await mount();
    await forward(w);
    await people(w, `${FIRST}, `);
    await saved(w, 1);
    await close(w);
    await forward(w);
    expect(to(w), "the recipient is gone").toContain(FIRST);
  });

  it("the last recipient was taken off", async () => {
    const w = await mount();
    await forward(w);
    await people(w, `${FIRST}, `);
    await words(w, "Have a look");
    await saved(w, 1);
    await words(w, "");
    await people(w, "");
    await close(w);
    await forward(w);
    expect(to(w)).toBe("");
  });

  it("an unfinished address stays as it was typed", async () => {
    const w = await mount();
    await forward(w);
    await people(w, `${FIRST}, ben@gar`);
    await close(w);
    await forward(w);
    expect(to(w)).toContain("ben@gar");
  });

  it("the tab was lost before the change was saved", async () => {
    const w = await mount();
    await forward(w);
    await people(w, `${FIRST}, `);
    await words(w, "Have a look");
    await saved(w, 1);
    await people(w, `${SECOND}, `);
    await words(w, "Have a look at this");
    const back = await lostTab(w);
    await forward(back);
    expect([back.now().replyBody.text, to(back).includes(SECOND)]).toEqual(["Have a look at this", true]);
  });

  it.each(["", "Have a look"])("the tab was lost before the people and the sender were saved, note %j", async (note) => {
    const w = await mount();
    await forward(w);
    await people(w, `${FIRST}, `);
    if (note) await words(w, note);
    expect((await saved(w, 1)).to.map((p) => p.address)).toEqual([FIRST]);
    await people(w, `${SECOND}, `);
    await act(async () => w.now().setReplyFromId("mb2"));
    await rounds(4);
    const back = await lostTab(w);
    await forward(back);
    expect([to(back).includes(SECOND), to(back).includes(FIRST), back.now().replyFromId]).toEqual([true, false, "mb2"]);
  });

  it("taken off and the tab lost before that was saved, nobody comes back", async () => {
    const w = await mount();
    await forward(w);
    await people(w, `${FIRST}, `);
    await saved(w, 1);
    await people(w, "");
    await rounds(4);
    const back = await lostTab(w);
    await forward(back);
    expect(to(back)).toBe("");
  });

  /** The device's notes as they stand, over a draft another device changed since. */
  async function changedThere(w: WritingWorld): Promise<WritingWorld> {
    const [row] = w.store.list<EngineDraft>("draft");
    const kept = { ...window.localStorage } as Record<string, string>;
    await unmountWritings();
    resetComposerForTest();
    for (const [k, v] of Object.entries(kept)) window.localStorage.setItem(k, v);
    const there = { ...row!, to: [{ address: SECOND, name: null }], contentRevision: "rev-there", updatedAt: LATER };
    return mount([there as EngineDraft]);
  }

  it.each([false, true])(
    "another device's newer draft brings its own people, each time it is opened; another sender chosen: %j",
    async (sender) => {
      const w = await mount();
      await forward(w);
      await people(w, `${FIRST}, `);
      await saved(w, 1);
      let back = await changedThere(w);
      await forward(back);
      expect(to(back)).toContain(SECOND);
      if (sender) {
        await act(async () => back.now().setReplyFromId("mb2"));
        expect((await saved(back, 1)).to.map((p) => p.address)).toEqual([SECOND]);
      }
      await close(back);
      await forward(back);
      expect([to(back).includes(SECOND), to(back).includes(FIRST)]).toEqual([true, false]);
      back = await lostTab(back);
      await forward(back);
      expect([to(back).includes(SECOND), to(back).includes(FIRST)]).toEqual([true, false]);
      expect(back.now().replyFromId).toBe(sender ? "mb2" : null);
    },
  );

  it("notes an earlier version left under a note since taken out do not come back", async () => {
    const w = await mount();
    await forward(w);
    await people(w, `${FIRST}, `);
    await act(async () => w.now().setReplyFromId("mb2"));
    await words(w, "Have a look");
    await saved(w, 1);
    const [key] = Object.keys({ ...window.localStorage }).filter((k) => window.localStorage.getItem(k)!.includes("envelope"));
    const { envelope, envelopeText, by } = JSON.parse(window.localStorage.getItem(key!)!) as Record<string, unknown>;
    await words(w, "");
    await people(w, `${SECOND}, `);
    await act(async () => w.now().setReplyFromId("mb1"));
    expect(await saved(w, 2)).toMatchObject({ mailboxId: "mb1", to: [{ address: SECOND }] });
    // The earlier version wrote nothing more once the note was gone.
    const notes = JSON.parse(window.localStorage.getItem(key!)!) as Record<string, unknown>;
    window.localStorage.setItem(key!, JSON.stringify({ ...notes, envelope, envelopeText, by }));
    const back = await lostTab(w);
    for (const time of ["once", "again"]) {
      await forward(back);
      expect([to(back).includes(SECOND), to(back).includes(FIRST), back.now().replyFromId === "mb2"], time).toEqual([
        true,
        false,
        false,
      ]);
      await close(back);
    }
  });

  it("another window's change of the sender leaves the recipient added in this one", async () => {
    const one = await mount();
    await forward(one);
    const two = await mount();
    await forward(two);
    await people(one, `${FIRST}, `);
    await rounds(2);
    await act(async () => two.now().setReplyFromId("mb2"));
    await rounds(2);
    expect(peopleKept(FIRST)).toBe(true);
  });

  it.each([`Ada <${FIRST.toUpperCase()}>, `, `${FIRST}, ben@gar`])(
    "one window changed the line to %j, then another one replaced and saved the recipient",
    async (line) => {
      const one = await mount();
      await forward(one);
      await people(one, `${FIRST}, `);
      await saved(one, 1);
      const two = await mount(structuredClone(one.store.list<EngineDraft>("draft")));
      await forward(two);
      expect(to(two)).toContain(FIRST);
      await people(one, line);
      await people(two, `${SECOND}, `);
      expect((await saved(two, 1)).to.map((p) => p.address)).toEqual([SECOND]);
      const back = await lostTab(two);
      await forward(back);
      expect([to(back).includes(SECOND), to(back).toLowerCase().includes(FIRST)]).toEqual([true, false]);
    },
  );

  it("a save lands over what another window left in the notes: the saved people count", async () => {
    const w = await mount();
    await forward(w);
    await people(w, `${FIRST}, `);
    await saved(w, 1);
    await people(w, `${SECOND}, `);
    // Another window had the first recipient on screen and changed how the name is written.
    const [key] = Object.keys({ ...window.localStorage }).filter((k) => window.localStorage.getItem(k)!.includes("envelope"));
    const notes = JSON.parse(window.localStorage.getItem(key!)!) as Record<string, unknown>;
    const there = { to: [{ address: FIRST, name: "Ada" }], envelopeText: { to: `Ada <${FIRST}>, `, cc: "", bcc: "" } };
    const envelope = { ...(notes.envelope as object), to: there.to };
    const by = { ...(notes.by as object), tab: "another-window" };
    window.localStorage.setItem(key!, JSON.stringify({ ...notes, envelope, envelopeText: there.envelopeText, by }));
    await saved(w, 2);
    const back = await lostTab(w);
    await forward(back);
    expect([to(back).includes(SECOND), to(back).includes(FIRST)]).toEqual([true, false]);
  });

  it("the recipient replaced under a note, the note taken out, and the tab lost before that was saved", async () => {
    const w = await mount();
    await forward(w);
    await people(w, `${FIRST}, `);
    await saved(w, 1);
    await words(w, "Have a look");
    await people(w, `${SECOND}, `);
    await words(w, "");
    const back = await lostTab(w);
    await forward(back);
    expect([to(back).includes(SECOND), to(back).includes(FIRST)]).toEqual([true, false]);
  });

  it("a note typed and taken out before anybody was named", async () => {
    const w = await mount();
    await forward(w);
    await words(w, "Have a look");
    await words(w, "");
    await people(w, `${FIRST}, `);
    const back = await lostTab(w);
    await forward(back);
    expect(to(back)).toContain(FIRST);
  });

  it("only the sender was chosen when the tab was lost", async () => {
    const w = await mount();
    await forward(w);
    await act(async () => w.now().setReplyFromId("mb2"));
    await rounds(2);
    const back = await lostTab(w);
    await forward(back);
    expect([back.now().replyFromId, to(back)]).toEqual(["mb2", ""]);
  });

  it("discarded and brought back with Undo, then closed", async () => {
    const w = await mount();
    await forward(w);
    await people(w, `${FIRST}, `);
    await saved(w, 1);
    await act(async () => w.now().discardReply());
    await waitFor(() => w.replyTo() === null, "the editor closed", 200);
    await undoIn(w);
    await waitFor(() => w.replyTo() === "m1", "the forward back", 200);
    expect(to(w)).toContain(FIRST);
    const back = await lostTab(w);
    await forward(back);
    expect(to(back)).toContain(FIRST);
  });

  it("discarded, the next forward starts with nobody", async () => {
    const w = await mount();
    await forward(w);
    await people(w, `${FIRST}, `);
    await saved(w, 1);
    await act(async () => w.now().discardReply());
    await waitFor(() => w.replyTo() === null, "the editor closed", 200);
    await rounds(20);
    await forward(w);
    expect(to(w)).toBe("");
  });

  it("sent, this device keeps none of its people", async () => {
    const w = await mount();
    await forward(w);
    await people(w, `${FIRST}, `);
    await saved(w, 1);
    expect(peopleKept(), "kept while it is written").toBe(true);
    await act(async () => w.now().sendReply("m1"));
    await waitFor(() => w.sent.some((m) => m.kind === "mail_send") && w.replyTo() === null, "the forward sent", 200);
    await rounds(20);
    expect(peopleKept()).toBe(false);
  });

  it("a forward only looked at keeps nothing (the control)", async () => {
    const w = await mount();
    await forward(w);
    await close(w);
    expect(peopleKept()).toBe(false);
    expect(saves(w)).toEqual([]);
  });
});

describe("a reply keeps the mailbox it was written from", () => {
  it("closed and opened again, and in what it saves next", async () => {
    const w = await mount();
    await reply(w);
    await act(async () => w.now().setReplyFromId("mb2"));
    await words(w, "Thursday works");
    expect((await saved(w, 1)).mailboxId).toBe("mb2");
    await close(w);
    await reply(w);
    expect(w.now().replyBody.text).toBe("Thursday works");
    expect(w.now().replyFromId, "the sender went back to the receiving mailbox").toBe("mb2");
    await words(w, "Thursday works, at ten");
    expect((await saved(w, 2)).mailboxId).toBe("mb2");
  });

  it("a forward too", async () => {
    const w = await mount();
    await forward(w);
    await act(async () => w.now().setReplyFromId("mb2"));
    await people(w, `${FIRST}, `);
    expect((await saved(w, 1)).mailboxId).toBe("mb2");
    await close(w);
    await forward(w);
    expect(w.now().replyFromId).toBe("mb2");
  });

  it("the tab was lost before the new sender was saved", async () => {
    const w = await mount();
    await reply(w);
    await words(w, "Thursday works");
    await saved(w, 1);
    await act(async () => w.now().setReplyFromId("mb2"));
    await rounds(4);
    const back = await lostTab(w);
    await reply(back);
    expect([back.now().replyBody.text, back.now().replyFromId]).toEqual(["Thursday works", "mb2"]);
  });

  it("only the quoted letter was edited", async () => {
    const w = await mount();
    await reply(w);
    await act(async () => w.now().setReplyFromId("mb2"));
    const html = `<blockquote ${QUOTED_HISTORY_ATTRIBUTE}="edited"><p>Only this part</p></blockquote>`;
    await act(async () => w.now().onReplyBody({ text: "", html }));
    await rounds(4);
    await close(w);
    await reply(w);
    expect(w.now().replyBody.html).toContain("Only this part");
    expect(w.now().replyFromId).toBe("mb2");
  });

  it("switched back to the receiving mailbox, it opens with that one", async () => {
    const w = await mount();
    await reply(w);
    await act(async () => w.now().setReplyFromId("mb2"));
    await words(w, "Thursday works");
    await saved(w, 1);
    await act(async () => w.now().setReplyFromId("mb1"));
    await words(w, "Thursday works, at ten");
    await saved(w, 2);
    await close(w);
    await reply(w);
    expect(w.now().replyFromId).not.toBe("mb2");
  });

  it.each(["", "Thursday works"])("only the subject was changed, over the words %j", async (text) => {
    const w = await mount();
    await reply(w);
    await act(async () => w.now().setReplyFromId("mb2"));
    if (text !== "") await words(w, text);
    await act(async () => w.now().onReplySubject("Thursday instead"));
    expect((await saved(w, 1)).mailboxId).toBe("mb2");
    if (text !== "") await words(w, "");
    await close(w);
    await rounds(20);
    const all = saves(w).length;
    await reply(w);
    expect([w.now().replySubjectEdit, w.now().replyFromId]).toEqual(["Thursday instead", "mb2"]);
    await close(w);
    expect(saves(w), "it was saved again under the receiving mailbox").toHaveLength(all);
    await reply(w);
    await words(w, "At ten");
    await close(w);
    await rounds(20);
    expect(saves(w).at(-1)).toMatchObject({ mailboxId: "mb2", subject: "Thursday instead", body: "At ten" });
  });

  it("picked for a reply with a new subject, the forward opened straight from it does not take it over", async () => {
    const w = await mount();
    await reply(w);
    await act(async () => w.now().onReplySubject("Thursday instead"));
    await act(async () => w.now().setReplyFromId("mb2"));
    await forward(w);
    await close(w);
    await forward(w);
    expect(w.now().replyFromId).toBeNull();
    await people(w, `${FIRST}, `);
    await close(w);
    await rounds(20);
    expect(saves(w).at(-1)).toMatchObject({ mailboxId: "mb1", to: [{ address: FIRST }] });
  });

  it("an emptied reply starts from the receiving mailbox again (the control)", async () => {
    const w = await mount();
    await reply(w);
    await act(async () => w.now().setReplyFromId("mb2"));
    await words(w, "Thursday works");
    await words(w, "");
    await close(w);
    await reply(w);
    expect(w.now().replyFromId).toBeNull();
  });
});

describe("a mailbox that only stands in for one that is switched off is no choice", () => {
  it.each(["a reply", "a forward"])("%s goes from the receiving mailbox again once that is back on", async (what) => {
    const open = what === "a reply" ? reply : forward;
    const w = await mount([], "mb1");
    await open(w);
    if (what === "a reply") await words(w, "Thursday works");
    else await people(w, "ada@gar");
    const back = await lostTab(w);
    await open(back);
    expect(back.now().replyFromId).toBeNull();
    if (what === "a forward") await people(back, `${FIRST}, `);
    else await words(back, "Thursday works, at ten");
    const all = saves(back).length;
    expect((await saved(back, all + 1)).mailboxId).toBe("mb1");
  });

  it.each(["a reply", "a forward"])("%s saved meanwhile goes from the receiving mailbox again too", async (what) => {
    const open = what === "a reply" ? reply : forward;
    const w = await mount([], "mb1");
    await open(w);
    if (what === "a forward") await people(w, `${FIRST}, `);
    await words(w, "Thursday works");
    expect((await saved(w, 1)).mailboxId).toBe("mb2");
    const back = await lostTab(w);
    for (let opened = 0; opened < 2; opened += 1) {
      await open(back);
      expect(back.now().replyFromId).toBeNull();
      await close(back);
    }
    await rounds(20);
    expect(back.store.list<EngineDraft>("draft").map((d) => d.mailboxId)).toEqual(["mb1"]);
  });

  /* The people of a reply without words are proposed anew; whether its mailbox was picked is known all the same. */
  it.each([
    ["it had no words", async (_w: WritingWorld) => undefined],
    [
      "its words were taken out again",
      async (w: WritingWorld) => {
        await words(w, "At ten");
        await saved(w, 1);
        await words(w, "");
      },
    ],
  ])("a reply with a new subject alone, saved meanwhile: %s", async (_what, before) => {
    const w = await mount([], "mb1");
    await reply(w);
    await act(async () => w.now().onReplySubject("Thursday instead"));
    await before(w);
    await close(w);
    await rounds(20);
    expect(w.store.list<EngineDraft>("draft").map((d) => d.mailboxId)).toEqual(["mb2"]);
    const back = await lostTab(w);
    for (let opened = 0; opened < 2; opened += 1) {
      await reply(back);
      expect(back.now().replyFromId).toBeNull();
      await close(back);
      await rounds(20);
    }
    expect(back.store.list<EngineDraft>("draft").map((d) => d.mailboxId)).toEqual(["mb1"]);
  });

  it("a mailbox picked for a new subject alone stays, however often the reply opens", async () => {
    const w = await mount([], "mb1");
    await reply(w);
    await act(async () => w.now().onReplySubject("Thursday instead"));
    await act(async () => w.now().setReplyFromId("mb2"));
    await close(w);
    await rounds(20);
    const back = await lostTab(w);
    for (let opened = 0; opened < 2; opened += 1) {
      await reply(back);
      expect(back.now().replyFromId).toBe("mb2");
      await close(back);
      await rounds(20);
    }
    expect(back.store.list<EngineDraft>("draft").map((d) => d.mailboxId)).toEqual(["mb2"]);
  });

  it("words taken out again and another mailbox picked after that: the draft's mailbox counts", async () => {
    const w = await mount();
    await reply(w);
    await words(w, "At ten");
    await saved(w, 1);
    await words(w, "");
    await act(async () => w.now().setReplyFromId("mb2"));
    await close(w);
    await rounds(20);
    expect(w.store.list<EngineDraft>("draft").map((d) => d.mailboxId)).toEqual(["mb2"]);
    const back = await lostTab(w);
    await reply(back);
    expect(back.now().replyFromId).toBe("mb2");
  });

  it("a saved reply only looked at meanwhile is not saved again", async () => {
    const w = await mount();
    await reply(w);
    await words(w, "Thursday works");
    await saved(w, 1);
    const off = await lostTab(w, "mb1");
    await reply(off);
    const back = await lostTab(off);
    await reply(back);
    await close(back);
    expect(saves(back)).toEqual([]);
  });

  it("a picked mailbox switched off for a while stands in the draft again once it is back on", async () => {
    const w = await mount();
    await reply(w);
    await act(async () => w.now().setReplyFromId("mb2"));
    await words(w, "Thursday works");
    await saved(w, 1);
    const off = await lostTab(w, "mb2");
    await reply(off);
    await close(off);
    await rounds(20);
    const back = await lostTab(off);
    await reply(back);
    expect(back.now().replyFromId).toBe("mb2");
    await close(back);
    await rounds(20);
    expect(back.store.list<EngineDraft>("draft").map((d) => d.mailboxId)).toEqual(["mb2"]);
    const all = saves(back).length;
    await reply(back);
    await close(back);
    await rounds(20);
    expect(saves(back)).toHaveLength(all);
  });

  it("the mailbox picked meanwhile stays", async () => {
    const w = await mount([], "mb1");
    await reply(w);
    await act(async () => w.now().setReplyFromId("mb2"));
    await words(w, "Thursday works");
    const back = await lostTab(w);
    await reply(back);
    expect(back.now().replyFromId).toBe("mb2");
  });
});

describe("over a subject alone the people are proposed anew whenever the reply opens", () => {
  const TEAM: Letter = { cc: [{ address: FIRST, name: "Ada" }] };
  const LIST = "list@garden.example";
  const subject = (w: WritingWorld, text = "Thursday instead") => act(async () => w.now().onReplySubject(text));
  /** Whom the reply goes to as it stands: words are written into it, and the save names the people. */
  const goesTo = async (w: WritingWorld): Promise<string[][]> => {
    await words(w, "At ten");
    await close(w);
    await rounds(20);
    const last = saves(w).at(-1)!;
    return [last.to, last.cc ?? []].map((line) => line.map((one) => one.address));
  };
  const author = message("m1").from.address;

  it.each([
    [true, "kept", [[author], []]],
    [true, "lost", [[author], []]],
    [false, "kept", [[author], [FIRST]]],
    [false, "lost", [[author], [FIRST]]],
  ] as const)("a reply to all: %s, opened the other way with the tab %s", async (all, tab, expected) => {
    let w = await mount([], undefined, TEAM);
    await reply(w, all);
    await subject(w);
    if (tab === "lost") w = await lostTab(w, undefined, TEAM);
    else await close(w);
    await reply(w, !all);
    expect(await goesTo(w)).toEqual(expected);
  });

  it.each([
    ["changed and put back", "Re: Subject m1"],
    ["changed", "Thursday instead"],
  ])("the subject %s, a Reply-To that arrives later is followed", async (_what, last) => {
    const w = await mount();
    await reply(w);
    await subject(w);
    await subject(w, last);
    const back = await lostTab(w, undefined, { replyTo: [{ address: LIST, name: "List" }] });
    await reply(back);
    expect((await goesTo(back))[0]).toEqual([LIST]);
  });

  it.each([
    ["only opened", [""]],
    ["changed and put back", [FIRST, ""]],
    ["begun and left again", ["ben@gar", ""]],
  ])("the people's lines %s", async (_what, steps) => {
    const w = await mount();
    await reply(w);
    await subject(w);
    for (const step of steps) await people(w, step || `The colleague <${author}>, `);
    const back = await lostTab(w, undefined, { replyTo: [{ address: LIST, name: "List" }] });
    await reply(back);
    expect((await goesTo(back))[0]).toEqual([LIST]);
  });

  it("chosen in a reply to all, a plain Reply proposes the sender again", async () => {
    const w = await mount([], undefined, TEAM);
    await reply(w, true);
    await subject(w);
    await people(w, `${SECOND}, `);
    await close(w);
    await reply(w);
    await close(w);
    await reply(w);
    expect(await goesTo(w)).toEqual([[author], []]);
  });

  it("the words taken out again, a plain Reply proposes the sender", async () => {
    const w = await mount([], undefined, TEAM);
    await reply(w, true);
    await words(w, "At ten");
    await subject(w);
    await saved(w, 1);
    await words(w, "");
    await close(w);
    await reply(w);
    expect(await goesTo(w)).toEqual([[author], []]);
  });
});
