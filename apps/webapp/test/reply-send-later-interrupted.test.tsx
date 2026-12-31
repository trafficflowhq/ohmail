// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import type { EngineDraft } from "@ohmail/wire";
import { readReplyMeta } from "@ohmail/app-logic/writing/mail-send";
import { DAY, draftRows } from "../../../test/_send-later-devices.js";
import { act, waitFor } from "./_draft-shell.js";
import { rounds } from "./_write-1-writing.js";
import en from "../messages/en.json";
import { AHEAD, extra, file, letters, words } from "./_reply-send-later.js";

const second = { ...file, filename: "second.txt" };

/** Scheduled, its draft saved, and the line gone before the appointment could be asked for. */
async function interrupted(withFile = false) {
  const story = await letters(true);
  const { b, device, id, w, at, mount } = story;
  if (withFile) await act(async () => w.now().setReplyAttachments([file]));
  device.cutAt(/\/schedule(-with-files)?$/, "line");
  await act(async () => w.now().sendReply(id, at));
  await waitFor(() => device.offline.value, "the line went", 400);
  await waitFor(() => !w.replyTo(), "outbox took the words");
  const mine = async () => (await draftRows(b.db)).filter((d) => d.accountId === b.session.accountId);
  expect(await mine()).toMatchObject([{ status: "draft", sendAt: null }]);
  const saved = (await mine())[0]!.id;
  const until = async (done: (row: Awaited<ReturnType<typeof mine>>[number] | undefined) => boolean) => {
    const row = async () => (await mine()).find((d) => d.id === saved);
    for (let i = 0; i < 300 && !done(await row()); i++) await rounds(4);
    expect(done(await row())).toBe(true);
  };
  const elsewhere = b.device("phone");
  const phone = await mount(elsewhere);
  await act(async () => phone.now().openDraft(phone.now().drafts.find((d) => d.id === saved)!));
  await rounds(6);
  const back = async (answered: () => boolean) => {
    await phone.unmount();
    device.offline.value = false;
    await act(async () => void window.dispatchEvent(new Event("online")));
    await waitFor(answered, "answer", 450);
    await act(async () => device.drain());
    await rounds(8);
  };
  const days = async (n: number) => {
    for (let day = 0; day < n; day++) {
      b.clock.advance(DAY);
      await b.pass();
    }
  };
  const kept = () => device.engine.abandoned()[0];
  return { ...story, saved, mine, until, elsewhere, phone, back, days, kept };
}

describe("a reply saved when the line went, before it was scheduled", () => {
  it("is scheduled once when nothing else happened to it", async () => {
    const { b, w, back, days, kept } = await interrupted(true);
    await back(() => w.reports.length > 0);
    expect(w.reports[0]!.message).toMatch(/^Scheduled for/);
    expect(kept()).toBeUndefined();
    await days(3);
    expect(b.deliveries).toMatchObject([{ attachments: [{ filename: file.filename }] }]);
    expect(b.deliveries[0]!.text).toContain(words);
  }, 20000);

  it.each(["cancelled", "left"])(
    "keeps to the later appointment made elsewhere and %s there",
    async (how) => {
      const { b, id, at, saved, until, elsewhere, phone, back, days, w } = await interrupted();
      const planned = new Date(Date.parse(at) + DAY).toISOString();
      // Later than the save, as another press always is.
      b.clock.advance(1000);
      await act(async () => phone.now().sendReply(id, planned));
      await until((row) => row?.status === "scheduled");
      if (how === "cancelled") {
        await act(async () => void (await elsewhere.engine.mutate({ kind: "draft_schedule_cancel", draftId: saved })));
        await until((row) => row?.status === "draft");
      }
      await back(() => w.reports.length > 0 || w.engine.abandoned().length > 0);
      await days(1);
      expect(b.deliveries).toHaveLength(0);
      await days(2);
      expect(b.deliveries).toHaveLength(how === "left" ? 1 : 0);
      await until((row) => row?.status === (how === "left" ? "sent" : "draft"));
    },
    20000,
  );

  it("changed elsewhere, stays whole with its file, which never joins the other words", async () => {
    const { b, id, w, saved, until, phone, back, kept } = await interrupted(true);
    await act(async () => {
      phone.now().onReplyBody({ text: extra, html: "" });
      phone.now().setReplyEnvelope({ to: "kim@kiln.example", cc: "", bcc: "" });
    });
    await until((row) => row?.body === extra);
    await back(() => kept() !== undefined);
    expect(kept()).toMatchObject({
      retryable: false,
      error: { code: "draft_changed" },
      mutation: { body: expect.stringContaining(words), attachments: [{ filename: file.filename }] },
    });
    await act(async () => w.now().openDraft(w.now().drafts.find((d) => d.id === saved)!));
    await rounds(6);
    expect(w.now().replyBody.text).toBe(extra);
    expect(w.now().replyAttachments).toEqual([]);
    expect(w.now().missingReplyFiles).toEqual([file.filename]);
    await act(async () => w.now().removeMissingReplyFiles());
    await act(async () => w.now().sendReply(id));
    await waitFor(() => b.deliveries.length > 0, "sent", 400);
    expect(b.deliveries).toHaveLength(1);
    expect(b.deliveries[0]!.attachments ?? []).toEqual([]);
  }, 20000);

  it("deleted elsewhere, stays whole and can be tried again after a reload", async () => {
    const { b, w, device, mount, until, phone, back, days, kept } = await interrupted(true);
    await act(async () => phone.now().discardReply());
    await until((row) => row === undefined);
    await back(() => kept() !== undefined);
    await w.unmount();
    await device.dispose();
    await mount(device);
    expect(kept()).toMatchObject({ retryable: true, error: { code: "not_found" } });
    await act(async () => void (await device.engine.retryAbandoned(kept()!.id)));
    expect(kept()).toBeUndefined();
    await days(3);
    expect(b.deliveries).toMatchObject([{ attachments: [{ filename: file.filename }] }]);
    expect(b.deliveries[0]!.text).toContain(words);
  }, 20000);
});

it("a draft deleted elsewhere leaves its plan to be tried again even while the list cannot be read", async () => {
  const { b, device, id, w, at, mount } = await letters(true);
  await waitFor(() => !!readReplyMeta(id, "desk").row?.rev, "saved");
  device.offline.value = true;
  await act(async () => w.now().onReplyBody({ text: `${words}\nBring gloves.`, html: "" }));
  await act(async () => w.now().sendReply(id, at));
  await waitFor(() => !w.replyTo(), "outbox took the words");
  const phone = await mount(b.device("phone"));
  await act(async () => phone.now().openDraft(phone.now().drafts.find((d) => d.body?.includes(words))!));
  await rounds(6);
  await act(async () => phone.now().discardReply());
  const gone = async () => !(await draftRows(b.db)).some((d) => d.accountId === b.session.accountId);
  for (let i = 0; i < 300 && !(await gone()); i++) await rounds(4);
  await phone.unmount();
  device.cutAt(/^\/sync/);
  device.offline.value = false;
  await act(async () => void window.dispatchEvent(new Event("online")));
  const kept = () => device.engine.abandoned()[0];
  await waitFor(() => kept() !== undefined, "refused", 450);
  expect(kept()).toMatchObject({ retryable: true, mutation: { body: expect.stringContaining("Bring gloves.") } });
}, 20000);

it.each([false, true])(
  "a second reply with a file is not lost when the planned one is opened (with words: %s)",
  async (withWords) => {
    const { device, id, w, at } = await letters(true);
    await act(async () => w.now().sendReply(id, at));
    await waitFor(() => w.reports.some((r) => r.message.startsWith("Scheduled for")), "planned", 400);
    await act(async () => w.now().openReply(id));
    await rounds(6);
    await act(async () => {
      if (withWords) w.now().onReplyBody({ text: extra, html: "" });
      w.now().setReplyAttachments([second]);
    });
    await rounds(6);
    await act(async () => screen.getByRole("button", { name: en.drafts.scheduledEdit }).click());
    if (!withWords) {
      await waitFor(() => w.reports.some((r) => r.message === en.drafts.heldReopenBlocked), "said");
      expect(w.now().replyAttachments).toEqual([second]);
      expect(w.engine.read().list("draft")).toMatchObject([{ status: "scheduled", sendAt: at }]);
      return;
    }
    await waitFor(() => w.now().replyBody.text.includes(words), "the planned one opened", 400);
    expect(w.now().replyAttachments).toEqual([]);
    await act(async () => device.pull());
    const other = w.now().drafts.find((d) => d.body?.includes(extra))!;
    await act(async () => w.now().openDraft(other));
    await waitFor(() => w.now().replyBody.text.includes(extra), "the second one again", 400);
    expect(w.now().replyAttachments).toEqual([second]);
  },
  20000,
);

it.each([
  ["removed", []],
  ["replaced under its name", [{ ...file, contentBase64: "bmV3" }]],
  ["joined by another", [file, second]],
] as const)("a file %s after Edit stays so when the reply is opened again after a reload", async (_what, files) => {
  const { b, device, id, w, at, mount } = await letters(true);
  await act(async () => w.now().setReplyAttachments([file]));
  await act(async () => w.now().sendReply(id, at));
  await waitFor(() => w.reports.some((r) => r.message.startsWith("Scheduled for")), "planned", 400);
  await act(async () => device.pull());
  await act(async () => w.now().openReply(id));
  await rounds(6);
  await act(async () => screen.getByRole("button", { name: en.drafts.scheduledEdit }).click());
  await waitFor(() => w.now().replyAttachments.length === 1, "the planned one opened with its file", 400);
  b.clock.advance(1000);
  await act(async () => {
    w.now().setReplyAttachments([...files]);
    w.now().onReplyBody({ text: extra, html: "" });
  });
  await rounds(20);
  await w.unmount();
  await rounds(20);
  await device.dispose();
  const again = await mount(device);
  await rounds(10);
  await act(async () => device.pull());
  await act(async () => again.now().openDraft(again.now().drafts.find((d) => d.body?.includes(extra))!));
  await waitFor(() => again.now().replyBody.text.includes(extra), "opened again", 400);
  expect(again.now().replyAttachments).toMatchObject(files);
  await act(async () => again.now().sendReply(id));
  await act(async () => device.drain());
  await waitFor(() => b.deliveries.length > 0, "sent", 500);
  const went = (b.deliveries[0]!.attachments ?? []) as readonly { filename: string; content: Uint8Array }[];
  expect(went.map((f) => [f.filename, Buffer.from(f.content).toString("base64")])).toEqual(
    files.map((f) => [f.filename, f.contentBase64]),
  );
}, 30000);

/** Planned with a file on the computer, taken back with Edit, its words changed, closed; then the phone has it open. */
async function openOnThePhone(restarted: boolean) {
  const { b, device, id, w, at, mount } = await letters(true);
  await act(async () => w.now().setReplyAttachments([file]));
  await act(async () => w.now().sendReply(id, at));
  await waitFor(() => w.reports.some((r) => r.message.startsWith("Scheduled for")), "planned", 400);
  await act(async () => device.pull());
  await act(async () => w.now().openReply(id));
  await rounds(6);
  await act(async () => screen.getByRole("button", { name: en.drafts.scheduledEdit }).click());
  await waitFor(() => w.now().replyAttachments.length === 1, "the planned one opened with its file", 400);
  b.clock.advance(1000);
  await act(async () => w.now().onReplyBody({ text: `${words} Soon.`, html: "" }));
  const saved = () => w.now().drafts.find((d) => d.body?.includes("Soon."));
  await waitFor(() => !!saved() && !device.engine.pendingMutations().length, "saved here", 400);
  await act(async () => w.now().closeReply());
  if (restarted) {
    await w.unmount();
    await rounds(20);
    await device.dispose();
  }
  b.clock.advance(1000);
  const elsewhere = b.device("phone");
  const phone = await mount(elsewhere);
  await act(async () => phone.now().openDraft(phone.now().drafts.find((d) => d.body?.includes("Soon."))!));
  await waitFor(() => phone.now().missingReplyFiles.length === 1, "the phone knows the name only", 400);
  const savedThere = async () => {
    await rounds(20);
    await waitFor(() => !elsewhere.engine.pendingMutations().length, "saved there", 400);
    b.clock.advance(1000);
  };
  const back = async (theirs: (d: EngineDraft) => boolean) => {
    await phone.unmount();
    const here = restarted ? await mount(device) : w;
    const row = () => here.now().drafts.find(theirs);
    // A read already under way may have asked before the phone saved.
    for (let i = 0; i < 5 && !row(); i++) await act(async () => device.pull());
    await act(async () => here.now().openDraft(row()!));
    await rounds(20);
    return here;
  };
  return { b, device, id, elsewhere, phone, savedThere, back };
}

const newer = { ...file, contentBase64: "bmV3" };

describe.each([true, false])("a file changed on the phone after Edit here (computer restarted: %s)", (restarted) => {
  it.each(["removed", "replaced under its name"])("%s: the old one never goes", async (how) => {
    const { b, device, id, phone, savedThere, back } = await openOnThePhone(restarted);
    await act(async () => {
      phone.now().removeMissingReplyFiles();
      if (how !== "removed") phone.now().setReplyAttachments([newer]);
      phone.now().onReplyBody({ text: extra, html: "" });
    });
    await savedThere();
    const here = await back((d) => !!d.body?.includes(extra));
    expect(here.now().replyAttachments).toEqual([]);
    expect(here.now().missingReplyFiles).toEqual(how === "removed" ? [] : [file.filename]);
    await act(async () => here.now().sendReply(id));
    await act(async () => device.drain());
    if (how !== "removed") return expect(b.deliveries).toEqual([]);
    await waitFor(() => b.deliveries.length > 0, "sent", 500);
    expect(b.deliveries.map((d) => d.attachments ?? [])).toEqual([[]]);
  }, 30000);

  it("taken off and replaced under its name, the words left alone: stays so after the words change here", async () => {
    const { b, device, id, elsewhere, phone, savedThere, back } = await openOnThePhone(restarted);
    const mine = async () => (await draftRows(b.db)).filter((d) => d.accountId === b.session.accountId)[0]!;
    const named = async (names: string[]) => {
      for (let i = 0; i < 200 && (await mine()).attachmentNames?.length !== names.length; i++) await rounds(4);
      expect((await mine()).attachmentNames).toEqual(names);
      await savedThere();
    };
    const row = (await mine()).id;
    const savedBy = (on: typeof device) => on.engine.store.get<EngineDraft>("draft", row)?.savedBy;
    const before = savedBy(elsewhere);
    await act(async () => phone.now().removeMissingReplyFiles());
    await named([]);
    await act(async () => phone.now().setReplyAttachments([newer]));
    await named([file.filename]);
    for (let i = 0; i < 5 && savedBy(elsewhere) === before; i++) await act(async () => elsewhere.pull());
    const theirs = savedBy(elsewhere);
    expect(theirs).not.toBe(before);
    const here = await back((d) => d.id === row && savedBy(device) === theirs);
    expect(here.now().missingReplyFiles).toEqual([file.filename]);
    await act(async () => here.now().onReplyBody({ text: `${words} Soon. Bring gloves.`, html: "" }));
    const again = () => here.now().drafts.find((d) => d.body?.includes("gloves"));
    await waitFor(() => !!again() && !device.engine.pendingMutations().length, "saved here again", 400);
    await act(async () => here.now().closeReply());
    await rounds(6);
    await act(async () => here.now().openDraft(again()!));
    await rounds(20);
    expect(here.now().replyAttachments).toEqual([]);
    expect(here.now().missingReplyFiles).toEqual([file.filename]);
    await act(async () => here.now().sendReply(id));
    await act(async () => device.drain());
    expect(b.deliveries).toEqual([]);
  }, 30000);
});

it.each([
  ["replaced under its name there", false],
  ["replaced under its name there, after a restart here", true],
  ["left alone there, after a restart here", true],
])("a reply that came too late keeps its file for its own version only: %s", async (what, restarted) => {
  const { b, device, id, w, at, mount } = await letters(true);
  // Without a signature the phone's save leaves the same content, so the version alone does not tell.
  await act(async () => w.now().removeReplySig());
  await waitFor(() => !!readReplyMeta(id, "desk").row?.rev, "saved", 500);
  await rounds(60);
  device.offline.value = true;
  await act(async () => w.now().setReplyAttachments([file]));
  await act(async () => w.now().sendReply(id, at));
  await waitFor(() => !w.replyTo(), "outbox took the words", 400);
  b.clock.advance(AHEAD + 1000);
  device.offline.value = false;
  await act(async () => void window.dispatchEvent(new Event("online")));
  await act(async () => device.drain());
  const mine = async () => (await draftRows(b.db)).filter((d) => d.accountId === b.session.accountId)[0]!;
  for (let i = 0; i < 100 && !(await mine()).sendError; i++) await rounds(4);
  const row = (await mine()).id;
  await act(async () => device.pull());
  await act(async () => w.now().closeReply());
  if (restarted) {
    await w.unmount();
    await rounds(20);
    await device.dispose();
  }
  b.clock.advance(1000);
  const elsewhere = b.device("phone");
  const phone = await mount(elsewhere);
  await act(async () => phone.now().openDraft(phone.now().drafts.find((d) => d.id === row)!));
  await waitFor(() => phone.now().missingReplyFiles.length === 1, "the phone knows the name only", 400);
  const replaced = what.startsWith("replaced");
  const savedBy = (on: typeof device) => on.engine.store.get<EngineDraft>("draft", row)?.savedBy;
  const content = (on: typeof device) => on.engine.store.get<EngineDraft>("draft", row)?.contentRevision;
  const left = content(elsewhere);
  const before = savedBy(elsewhere);
  if (replaced) {
    for (const next of [null, newer]) {
      const was = savedBy(elsewhere);
      await act(async () => (next ? phone.now().setReplyAttachments([next]) : phone.now().removeMissingReplyFiles()));
      for (let i = 0; i < 60 && savedBy(elsewhere) === was; i++) {
        await rounds(20);
        await act(async () => elsewhere.pull());
      }
      b.clock.advance(1000);
    }
    expect(savedBy(elsewhere)).not.toBe(before);
  }
  await phone.unmount();
  // The closing page may save once more.
  await rounds(20);
  for (let i = 0; i < 3; i++) await act(async () => elsewhere.pull());
  const theirs = savedBy(elsewhere);
  const here = restarted ? await mount(device) : w;
  for (let i = 0; i < 5 && savedBy(device) !== theirs; i++) await act(async () => device.pull());
  expect(savedBy(device)).toBe(theirs);
  expect(content(device)).toBe(left);
  await act(async () => here.now().openDraft(here.now().drafts.find((d) => d.id === row)!));
  await rounds(20);
  expect(here.now().replyAttachments).toMatchObject(replaced ? [] : [{ filename: file.filename }]);
  expect(here.now().missingReplyFiles).toEqual(replaced ? [file.filename] : []);
}, 30000);

type World = Awaited<ReturnType<typeof letters>>;
const saveOf = (on: World["device"], row: string) => on.engine.store.get<EngineDraft>("draft", row)?.savedBy;

/** The phone takes the reply's file off and puts another one under the same name. */
async function replaceOnThePhone({ b, mount }: World, row: string): Promise<World["device"]> {
  b.clock.advance(1000);
  const elsewhere = b.device("phone");
  const phone = await mount(elsewhere);
  await act(async () => phone.now().openDraft(phone.now().drafts.find((d) => d.id === row)!));
  await waitFor(() => phone.now().missingReplyFiles.length === 1, "the phone knows the name only", 400);
  for (const next of [null, newer]) {
    const was = saveOf(elsewhere, row);
    await act(async () => (next ? phone.now().setReplyAttachments([next]) : phone.now().removeMissingReplyFiles()));
    for (let i = 0; i < 60 && saveOf(elsewhere, row) === was; i++) {
      await rounds(20);
      await act(async () => elsewhere.pull());
    }
    b.clock.advance(1000);
  }
  await phone.unmount();
  await rounds(20);
  return elsewhere;
}

it.each([false, true])("closed after the save and before the appointment (the change seen before: %s), its file replaced on the phone under its name: the old one never goes", async (seen) => {
  const world = await letters(true);
  const { b, device, id, w, at, mount } = world;
  await act(async () => {
    w.now().removeReplySig();
    w.now().setReplyAttachments([file]);
  });
  device.cutAt(/\/schedule(-with-files)?$/, "line");
  await act(async () => w.now().sendReply(id, at));
  await waitFor(() => device.offline.value, "the line went", 400);
  await waitFor(() => !w.replyTo(), "outbox took the words");
  const close = async () => {
    await w.unmount();
    await rounds(20);
    await device.dispose();
    device.cutAt(null);
  };
  if (!seen) await close();
  const row = (await draftRows(b.db)).filter((d) => d.accountId === b.session.accountId)[0]!.id;
  const elsewhere = await replaceOnThePhone(world, row);
  device.offline.value = false;
  if (seen) {
    device.cutAt(/\/send-attempt$/);
    await act(async () => void window.dispatchEvent(new Event("online")));
    await act(async () => device.drain());
    for (let i = 0; i < 5 && saveOf(device, row) !== saveOf(elsewhere, row); i++) await act(async () => device.pull());
    expect(saveOf(device, row)).toBe(saveOf(elsewhere, row));
    await close();
  }
  const here = await mount(device);
  await act(async () => void window.dispatchEvent(new Event("online")));
  await act(async () => device.drain());
  for (let i = 0; i < 3; i++) await act(async () => device.pull());
  await rounds(20);
  await act(async () => here.now().openDraft(here.now().drafts.find((d) => d.id === row)!));
  await rounds(20);
  expect(here.now().replyAttachments).toEqual([]);
  expect(here.now().missingReplyFiles).toEqual([file.filename]);
  await act(async () => here.now().sendReply(id));
  await act(async () => device.drain());
  expect(b.deliveries).toEqual([]);
}, 30000);

/** A reply with one file, saved on the server under its name; the save of the next press is what each case breaks. */
async function savedWithFile() {
  const world = await letters(true);
  const { b, device, id, w } = world;
  await act(async () => {
    w.now().removeReplySig();
    w.now().setReplyAttachments([file]);
  });
  const mine = async () => (await draftRows(b.db)).filter((d) => d.accountId === b.session.accountId);
  for (let i = 0; i < 100 && (await mine())[0]?.attachmentNames?.length !== 1; i++) await rounds(4);
  const row = (await mine())[0]!.id;
  await waitFor(() => readReplyMeta(id, "desk").row?.id === row, "saved", 400);
  await act(async () => device.drain());
  return { ...world, mine, row };
}

it("the plan's save arrived and its answer was lost, its file replaced on the phone under its name: the old one is not planned and never goes", async () => {
  const world = await savedWithFile();
  const { b, device, id, w, at, mine, row } = world;
  device.loseNextAnswer(`/drafts/${row}`);
  await act(async () => w.now().sendReply(id, at));
  await waitFor(() => device.answers.some((a) => a.lost), "the answer was lost", 400);
  device.offline.value = true;
  await waitFor(() => !w.replyTo(), "outbox took the words");
  await replaceOnThePhone(world, row);
  device.offline.value = false;
  await act(async () => void window.dispatchEvent(new Event("online")));
  await act(async () => device.drain());
  for (let i = 0; i < 3; i++) await act(async () => device.pull());
  await rounds(20);
  expect(await mine()).toMatchObject([{ status: "draft", sendAt: null }]);
  await act(async () => w.now().openDraft(w.now().drafts.find((d) => d.id === row)!));
  await rounds(20);
  expect(w.now().replyAttachments).toEqual([]);
  expect(w.now().missingReplyFiles).toEqual([file.filename]);
  await act(async () => w.now().sendReply(id));
  await act(async () => device.drain());
  expect(b.deliveries).toEqual([]);
}, 30000);

it.each(["on its way", "waiting behind another change"])("planned while a save of the same reply was still %s, closed before the plan's own save arrived: planned after the start", async (how) => {
  const { b, device, id, w, at, mount, mine, row } = await savedWithFile();
  const held = (path?: RegExp) => {
    const write: { go?: () => void } = {};
    device.holdNextWrite({ then: (done: () => void) => void (write.go = done) } as unknown as Promise<void>, path);
    return write;
  };
  const save = new RegExp(`/drafts/${row}$`);
  const behind = how !== "on its way" ? held(/\/triage$/) : undefined;
  if (behind) {
    await act(async () => void device.engine.mutate({ kind: "triage_set", messageId: id, state: "reply_later" }));
    await waitFor(() => behind.go !== undefined, "the other change is on its way", 400);
  }
  const saving = held(save);
  await act(async () => w.now().onReplyBody({ text: extra, html: "" }));
  if (behind) await waitFor(() => device.engine.read().get<EngineDraft>("draft", row)?.body === extra, "the save waits", 800);
  else await waitFor(() => saving.go !== undefined, "the save is on its way", 800);
  expect(saving.go === undefined).toBe(behind !== undefined);
  await act(async () => w.now().sendReply(id, at));
  await waitFor(() => !w.replyTo(), "outbox took the words");
  if (behind) {
    await act(async () => behind.go!());
    await waitFor(() => saving.go !== undefined, "the save is on its way", 800);
  }
  device.cutAt(save, "line");
  await act(async () => saving.go!());
  await waitFor(() => device.offline.value, "the line went", 400);
  await w.unmount();
  await rounds(20);
  await device.dispose();
  b.clock.advance(60_000);
  device.offline.value = false;
  await mount(device);
  await act(async () => void window.dispatchEvent(new Event("online")));
  await act(async () => device.drain());
  for (let i = 0; i < 100 && (await mine())[0]?.status !== "scheduled"; i++) await rounds(4);
  expect(await mine()).toMatchObject([{ status: "scheduled" }]);
}, 30000);

it("a file attached offline is known by name on the phone when the time passed before the plan arrived", async () => {
  const { b, device, id, w, at, mount } = await letters(true);
  await waitFor(() => !!readReplyMeta(id, "desk").row?.rev, "saved");
  device.offline.value = true;
  await act(async () => w.now().setReplyAttachments([file]));
  await act(async () => w.now().sendReply(id, at));
  await waitFor(() => !w.replyTo(), "outbox took the words");
  b.clock.advance(AHEAD + 1000);
  device.offline.value = false;
  await act(async () => void window.dispatchEvent(new Event("online")));
  await act(async () => device.drain());
  const mine = async () => (await draftRows(b.db)).filter((d) => d.accountId === b.session.accountId);
  for (let i = 0; i < 100 && !(await mine())[0]?.sendError; i++) await rounds(4);
  expect(await mine()).toMatchObject([{ status: "draft", attachmentNames: [file.filename] }]);
  const phone = await mount(b.device("phone"));
  await act(async () => phone.now().openDraft(phone.now().drafts.find((d) => d.body?.includes(words))!));
  await waitFor(() => phone.now().missingReplyFiles.length === 1, "the phone says which file is missing", 400);
  await act(async () => phone.now().sendReply(id));
  await rounds(20);
  expect(b.deliveries).toEqual([]);
}, 30000);
