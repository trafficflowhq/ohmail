// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { mailboxes } from "@trafficflow/db";
import { fireEvent, screen, within } from "@testing-library/react";
import { scheduledSendsList } from "@ohmail/client-engine";
import type { EngineDraft, EngineMessage } from "@ohmail/wire";
import { readReplyDraft, readReplyMeta } from "@ohmail/app-logic/writing/mail-send";
import { DAY, draftRows, numbers } from "../../../test/_send-later-devices.js";
import { act, message, replyDraft, waitFor } from "./_draft-shell.js";
import { mountWriting, rounds, openSignature } from "./_write-1-writing.js";
import en from "../messages/en.json";
import * as kit from "./_reply-send-later.js";
import type { Story } from "./_reply-send-later.js";
const { letters, extra, secondReply, verify, words, signature, subject, audience, file, AHEAD } = kit;

const later = () => screen.getByRole<HTMLButtonElement>("button", { name: en.write.later.verb });

it("schedules the saved reply once, with its thread, sender, audience, signature and file", async () => {
  const { b, device, id, w, other, at } = await letters();
  const { sender, parent, root } = kit;
  await act(async () => w.now().setReplyAttachments([file]));
  await act(async () => {
    const res = await device.engine.mutate({ kind: "triage_set", messageId: id, state: "reply_later" });
    expect(res.status).toBe("confirmed");
  });
  await waitFor(() => !!readReplyMeta(id, device.name).row?.rev, "reply saved", 400);
  const saved = w.engine.read().list<EngineDraft>("draft")[0]!;
  expect(later().disabled).toBe(false);
  await act(async () => w.now().sendReply(id, at));
  await waitFor(() => w.replyTo() === null, "the scheduled reply closes");
  await waitFor(() => w.reports.some((r) => r.message.startsWith("Scheduled for")), "confirmed");
  expect(readReplyDraft(id, device.name).text).toBe("");
  await waitFor(
    () =>
      device.answers.some(
        (a) =>
          a.path.endsWith("/triage") && (a.request as { state: string }).state === "none" && a.status === 200,
      ),
    "no longer put off",
  );
  const update = device.answers.find((a) => a.method === "PUT" && a.path === "/drafts/" + saved.id);
  expect(update?.request).toMatchObject({ ifContentRevision: saved.contentRevision });
  expect(await draftRows(b.db)).toMatchObject([
    {
      id: saved.id,
      status: "scheduled",
      inReplyToMessageId: id,
      mailboxId: other,
      sendAt: new Date(at),
      sendFiles: 1,
    },
  ]);
  expect(scheduledSendsList(w.engine.read())).toMatchObject([{ id: saved.id, sendAt: at }]);
  await b.pass();
  expect(b.deliveries).toHaveLength(0);
  await act(async () => w.now().openReply(id));
  await rounds(4);
  expect(w.now().replyBody.text).toBe("");
  expect(w.now().replySendState(id).phase).toBe("idle");
  await act(async () => screen.getByRole("button", { name: en.drafts.scheduledEdit }).click());
  await waitFor(() => w.now().replyBody.text.includes(words), "restored reply");
  expect(w.now().replyFromId).toBe(other);
  expect(w.now().replyAttachments).toMatchObject([file]);
  expect(w.now().replyEnvelope?.bcc).toContain(audience.bcc);
  expect(w.now().plannedBefore()).toBe(at);
  await act(async () => later().click());
  await rounds(4);
  const first = screen.getAllByRole("menuitem")[0]!;
  expect(first.textContent).toContain(en.write.later.before);
  await act(async () => first.click());
  await waitFor(
    () => w.replyTo() === null && w.reports.filter((r) => r.message.startsWith("Scheduled for")).length === 2,
    "scheduled again",
  );
  b.clock.advance(DAY);
  await b.pass();
  await b.pass();
  expect(b.deliveries).toMatchObject([
    {
      from: sender,
      to: [audience.to],
      cc: [audience.cc],
      bcc: [audience.bcc],
      subject,
      inReplyTo: parent,
      references: root + " " + parent,
      attachments: [{ filename: file.filename }],
    },
  ]);
  expect(b.deliveries[0]!.text).toContain(words);
  expect(b.deliveries[0]!.text.split(signature)).toHaveLength(2);
  await device.pull();
  const header = b.deliveries[0]!.messageId!.replace(/[<>]/g, "");
  const mail = w.engine.read().list<EngineMessage>("message");
  const copies = mail.filter((m) => m.messageIdHeader === header);
  expect(copies).toHaveLength(1);
  expect(copies[0]!.threadId).toBe(w.engine.read().get<EngineMessage>("message", id)!.threadId);
}, 60000);

it("reports files lost when a scheduled reply returns to Drafts", async () => {
  const id = "letter";
  const row = { ...replyDraft("kept", id, words), sendFiles: 2 };
  const w = await mountWriting({ messages: [message(id)], sheet: [id], drafts: [row], hash: "#/ohbox" });
  await act(async () => w.now().openDraft(row));
  await rounds(4);
  const note = "This message was scheduled with 2 files that were not kept.";
  expect(w.el.textContent).toContain(note);
  await act(async () => w.now().setReplyAttachments([file]));
  expect(w.el.textContent).not.toContain(note);
});

it("folds Send later before Discard and keeps it off for a forward", async () => {
  const id = "letter";
  const w = await mountWriting({ messages: [message(id)], sheet: [id], hash: "#/ohbox" });
  await act(async () => w.now().openForward(id));
  await rounds(5);
  await act(async () => {
    w.now().setReplyEnvelope(audience);
    w.now().onReplyBody({ text: words, html: "" });
  });
  const discard = screen.getByRole("button", { name: en.write.discard });
  // The clock says why it rests; no line stands over the foot of every forward.
  const clock = screen.getByRole<HTMLButtonElement>("button", {
    name: `${en.write.later.verb}. ${en.compose.sendLaterNoForwards}`,
  });
  expect(clock.disabled).toBe(true);
  expect(Number(clock.dataset.rank)).toBeGreaterThan(Number(discard.dataset.rank));
  expect(screen.queryByText(en.compose.sendLaterNoForwards)).toBeNull();
});

describe("a reply planned without a connection", () => {
  const offline = async (linked = false, withFile = false) => {
    const story = await letters(true, linked);
    const { device, w, id, at } = story;
    const { reports } = w;
    device.offline.value = true;
    if (withFile) await act(async () => w.now().setReplyAttachments([file]));
    await act(async () => w.now().sendReply(id, at));
    await waitFor(() => !w.replyTo(), "outbox took the words");
    const back = async (answered = () => reports.length > 0) => {
      device.offline.value = false;
      await act(async () => void window.dispatchEvent(new Event("online")));
      await waitFor(answered, "answer", 450);
      await act(async () => device.drain());
      await rounds(8);
    };
    const open = async () => {
      await act(async () => w.now().openReply(id));
      await rounds(6);
    };
    return { ...story, back, open };
  };

  it("lets a second one be planned only once the first has reached the server", async () => {
    const { b, w, back, open } = await offline();
    await open();
    await act(async () => w.now().onReplyBody({ text: extra, html: "" }));
    const waits = { name: `${en.write.later.verb}. ${en.compose.sendLaterWaits}` };
    expect(screen.getByRole<HTMLButtonElement>("button", waits).disabled).toBe(true);
    await back();
    expect(w.reports[0]!.message).toMatch(/^Scheduled for/);
    expect(later().disabled).toBe(false);
    b.clock.advance(DAY);
    await b.pass();
    expect(b.deliveries.map((d) => d.text)).toEqual([expect.stringContaining(words)]);
  }, 15000);

  it("taken back before it reached the server, is never said to be scheduled", async () => {
    const { b, w, back, open } = await offline();
    await open();
    await act(async () => screen.getByRole("button", { name: en.drafts.scheduledEdit }).click());
    await waitFor(() => w.reports.length === 1, "the cancel waits");
    await back();
    await waitFor(() => w.reports.length > 1, "taken back");
    expect(w.reports.map((r) => r.message)).toEqual([
      en.drafts.scheduleCancelQueued,
      en.drafts.scheduledNowDraft,
    ]);
    b.clock.advance(DAY);
    await b.pass();
    expect(b.deliveries).toHaveLength(0);
    const mine = (await draftRows(b.db)).filter((d) => d.accountId === b.session.accountId);
    expect(mine).toMatchObject([{ status: "draft", sendAt: null }]);
  }, 15000);

  it.each(["", "another reply", "another file"])(
    "refused before a draft held it, stays whole beside %s and goes when it is tried again",
    async (beside) => {
      const { b, w, id, other, device, mount, back, open } = await offline(false, true);
      await open();
      if (beside === "another reply") await act(async () => w.now().onReplyBody({ text: extra, html: "" }));
      if (beside === "another file")
        await act(async () => w.now().setReplyAttachments([{ ...file, filename: "second.txt" }]));
      const status = (to: "disabled" | "active") =>
        b.db.update(mailboxes).set({ status: to }).where(eq(mailboxes.id, other));
      await status("disabled");
      await back(() => device.engine.abandoned().length > 0);
    const [kept] = device.engine.abandoned();
      expect(kept).toMatchObject({ retryable: true, error: { status: 400 } });
      expect(w.reports).toEqual([]);
      const body = beside === "another reply" ? extra : "";
      expect(w.now().replyBody.text).toBe(body);
      expect(w.now().replyAttachments.map((f) => f.filename)).toEqual(
        beside === "another file" ? ["second.txt"] : [],
      );
      await w.unmount();
      await device.dispose();
      await status("active");
      const again = await mount(device);
      expect(again.now().replyBody.text).toBe(body);
      await act(async () => void (await device.engine.retryAbandoned(kept!.id)));
      expect(device.engine.abandoned()).toEqual([]);
      b.clock.advance(DAY);
      await b.pass();
      expect(b.deliveries).toHaveLength(1);
      expect(b.deliveries[0]).toMatchObject({
        to: [audience.to],
        cc: [audience.cc],
        bcc: [audience.bcc],
        attachments: [{ filename: file.filename }],
      });
      expect(b.deliveries[0]!.text.split(signature)).toHaveLength(2);
      expect(b.deliveries[0]!.text).toContain(words);
    },
    15000,
  );

  it.each([false, true])(
    "whose draft was changed elsewhere meanwhile, leaves both versions (last words typed offline: %s)",
    async (typed) => {
      const { b, w, id, device, mount, at } = await letters(true);
      await waitFor(() => !!readReplyMeta(id, "desk").row?.rev, "saved");
      const saved = readReplyMeta(id, "desk").row!.id;
      device.offline.value = true;
      if (typed)
        await act(async () => w.now().onReplyBody({ text: `${words}\nBring gloves.`, html: "" }));
      await act(async () => w.now().sendReply(id, at));
      await waitFor(() => !w.replyTo(), "outbox took the words");
      const phone = await mount(b.device("phone"));
      const row = () => phone.now().drafts.find((d) => d.body?.includes(words));
      await act(async () => phone.now().openDraft(row()!));
      await rounds(6);
      await act(async () => phone.now().onReplyBody({ text: extra, html: "" }));
      const changed = async () => (await draftRows(b.db)).some((d) => d.id === saved && d.body === extra);
      for (let i = 0; i < 200 && !(await changed()); i++) await rounds(4);
      expect(await changed()).toBe(true);
      await phone.unmount();
      device.offline.value = false;
      await act(async () => void window.dispatchEvent(new Event("online")));
      const kept = () => device.engine.abandoned()[0];
      await waitFor(() => kept() !== undefined, "refused", 450);
      // The draft it was planned from still stands and can be sent, so the words are only there to copy.
      expect(kept()).toMatchObject({
        retryable: false,
        error: { code: "draft_changed" },
        mutation: { body: expect.stringContaining(typed ? "Bring gloves." : words) },
      });
      expect(w.reports).toEqual([]);
      b.clock.advance(DAY);
      await b.pass();
      expect(b.deliveries).toHaveLength(0);
      const mine = (await draftRows(b.db)).filter((d) => d.accountId === b.session.accountId);
      expect(mine).toMatchObject([{ id: saved, status: "draft", body: extra, sendAt: null }]);
    },
    20000,
  );

  it.each(["discarded", "sent", "planned"])(
    "whose draft was %s elsewhere meanwhile, stays whole and never goes twice",
    async (how) => {
      const { b, w, id, device, mount, at } = await letters(true);
      await waitFor(() => !!readReplyMeta(id, "desk").row?.rev, "saved");
      const saved = readReplyMeta(id, "desk").row!.id;
      device.offline.value = true;
      await act(async () => w.now().sendReply(id, at));
      await waitFor(() => !w.replyTo(), "outbox took the words");
      const phone = await mount(b.device("phone"));
      await act(async () => phone.now().openDraft(phone.now().drafts.find((d) => d.id === saved)!));
      await rounds(6);
      const later = new Date(Date.parse(at) + DAY).toISOString();
      await act(async () => {
        if (how === "discarded") phone.now().discardReply();
        else phone.now().sendReply(id, how === "planned" ? later : undefined);
      });
      const row = async () => (await draftRows(b.db)).find((d) => d.id === saved)?.status;
      const wanted = { discarded: undefined, sent: "sent", planned: "scheduled" }[how];
      for (let i = 0; i < 300 && (await row()) !== wanted; i++) await rounds(4);
      expect(await row()).toBe(wanted);
      await phone.unmount();
      device.offline.value = false;
      await act(async () => void window.dispatchEvent(new Event("online")));
      const kept = () => device.engine.abandoned()[0];
      await waitFor(() => kept() !== undefined, "refused", 450);
      expect(w.reports).toEqual([]);
      expect(kept()).toMatchObject({
        retryable: how === "discarded",
        error: { code: { discarded: "not_found", sent: "draft_sent", planned: "draft_changed" }[how] },
        mutation: { body: expect.stringContaining(words) },
      });
      if (how === "discarded") await act(async () => void (await device.engine.retryAbandoned(kept()!.id)));
      for (let day = 0; day < 3; day++) {
        b.clock.advance(DAY);
        await b.pass();
      }
      expect(b.deliveries.map((d) => d.text)).toEqual([expect.stringContaining(words)]);
    },
    20000,
  );

  it("tried again after its time, becomes a draft with its words, people and file", async () => {
    const { b, w, id, other, device, back } = await offline(false, true);
    const status = (to: "disabled" | "active") =>
      b.db.update(mailboxes).set({ status: to }).where(eq(mailboxes.id, other));
    await status("disabled");
    await back(() => device.engine.abandoned().length > 0);
    await status("active");
    b.clock.advance(2 * DAY);
    vi.setSystemTime(b.clock.now());
    await act(async () => void (await device.engine.retryAbandoned(device.engine.abandoned()[0]!.id)));
    await rounds(20);
    expect(device.engine.abandoned()).toEqual([]);
    const mine = (await draftRows(b.db)).filter((d) => d.accountId === b.session.accountId);
    expect(mine).toMatchObject([{ status: "draft", sendAt: null, mailboxId: other, body: expect.stringContaining(words) }]);
    await act(async () => w.now().openReply(id));
    await rounds(8);
    expect(w.now().replyBody.text).toBe(words);
    expect(w.now().replyAttachments.map((f) => f.filename)).toEqual([file.filename]);
    expect(b.deliveries).toEqual([]);
  }, 15000);

  it.each([false, true])("too late, changed and sent elsewhere, has one signature (formatted: %s)", async (linked) => {
    const { b, w, id, device, mount, back, open } = await offline(linked);
    b.clock.advance(AHEAD + 1000);
    vi.setSystemTime(b.clock.now());
    await back();
    await open();
    expect(w.now().replyBody.text).toBe(words);
    await act(async () => w.now().onReplyBody({ text: `${words}\nBring gloves.`, html: "" }));
    const saved = () => device.engine.read().list<EngineDraft>("draft");
    await waitFor(() => saved().some((d) => d.body?.includes("gloves")), "saved", 500);
    await act(async () => w.now().closeReply());
    await device.drain();
    const phone = await mount(b.device("phone"));
    await act(async () => phone.now().sendReply(id));
    await waitFor(() => b.deliveries.length > 0, "sent");
    expect(b.deliveries[0]!.text).toContain("Bring gloves.");
    expect(b.deliveries[0]!.text.split(signature)).toHaveLength(2);
  }, 15000);
});

const pick = numbers(725);
const choose = <T,>(...steps: T[]) => steps[Math.floor(pick() * steps.length)]!;
const paths = [
  "letter edit",
  "letter removed edit",
  "lost reload back shortcut",
  "offline second back",
  "offline reload late shortcut",
  "windows plan shortcut",
  "offline saved back shortcut",
  "offline late again phone",
  "offline late reload shortcut",
  "offline late window done",
  "offline late phone shortcut",
  "offline late change done",
  "offline late send",
  "plan phone cancel desk",
  "plan file cancel send",
  "removed edit",
  "plan secondDraft edit second",
  "plan cancel phone",
  "focus plan edit",
];
const draws = paths.length + 3;
for (let i = 0; paths.length < draws && i < 150; i++) {
  const start = choose("lost", "offline", "plan", "removed");
  const step = choose("reload", "window", "phone");
  const path =
    start === "offline" && pick() < 0.5
      ? [start, "late", step, choose("done", "shortcut", "send", "again")]
      : [
          start,
          ...(["lost", "offline"].includes(start) ? ["reload", "back"] : [step]),
          choose("shortcut", "second", "edit"),
        ];
  if (!paths.includes(path.join(" "))) paths.push(path.join(" "));
}

async function letterEdit(story: Story, path: string) {
  const { device, other, at } = story;
  await story.w.unmount();
  const w = await mountWriting({
    account: { engine: device.engine, mailboxId: other },
    signatures: { [other]: signature },
  });
  const removed = path.includes("removed");
  const write = (body: string) =>
    act(async () => w.now().onComposeFields({ ...w.now().compose, to: audience.to, subject, body }));
  await rounds(6);
  await write(words);
  if (removed) await act(async () => w.now().removeComposeSig());
  for (const turn of [1, 2]) {
    await act(async () => w.now().sendCompose(at));
    await waitFor(
      () => w.reports.filter((r) => r.message.startsWith("Scheduled for")).length === turn,
      "letter scheduled " + turn,
    );
    if (turn === 2) break;
    await waitFor(() => !w.now().compose.body, "letter closed");
    await act(async () => w.now().editScheduled(scheduledSendsList(w.engine.read())[0]!));
    await waitFor(
      () => w.reports.some((r) => r.message === en.drafts.scheduledTakenBack),
      "letter cancelled",
    );
    await waitFor(() => w.now().compose.body.includes(words), "letter back");
    expect(w.now().compose.sig?.kind).toBe("removed");
    await write(w.now().compose.body + "\nBring gloves.");
  }
  await verify(story, [], Date.parse(at), removed, path);
}

async function checkFocus(w: Story["w"]) {
  await act(async () => w.now().onReplyBody({ text: words + "\nThanks", html: "" }));
  await openSignature();
  const field = within(w.el).getByRole("textbox", { name: en.write.signature.label });
  await act(async () => {
    field.focus();
    field.textContent = "Thanks";
    fireEvent.input(field);
  });
  expect(document.activeElement).toBe(field);
  await act(async () => w.now().onReplySig({ kind: "following" }));
}

type Delivery = { text: string; at: number; signed: boolean };
function actions({ id, b }: Story, w: Story["w"], here: Story["device"], expected: Delivery[]) {
  const now = () => b.clock.now().getTime();
  const open = async () => {
    await act(async () => w.now().openReply(id));
    await rounds(3);
  };
  const key = (repeat: boolean) =>
    act(async () => {
      const field = within(w.el).getByRole("textbox", { name: en.write.reply.text });
      fireEvent.keyDown(field, { key: "Enter", ctrlKey: true, repeat });
    });
  const plan = async (due: number, lost = false, tab?: Story["w"] | null) => {
    const before = w.reports.length;
    await act(async () => w.now().sendReply(id, new Date(due).toISOString()));
    await waitFor(() => !w.replyTo(), "outbox took the words");
    expect(readReplyDraft(id, here.name).text).toBe("");
    expect(w.now().replyBody.text).toBe("");
    expect(w.now().outgoingOf(id)).toBeNull();
    if (tab) {
      await waitFor(() => !tab.now().replyBody.text, "other editor empty");
      await act(async () => tab.now().sendReply(id));
    }
    if (!here.offline.value && !lost)
      await waitFor(
        () => w.reports.slice(before).some((r) => r.message.startsWith("Scheduled for")),
        "scheduled",
      );
    await open();
    expect(w.el.textContent).toContain("A reply is scheduled for");
    expect(w.now().replyBody.text).not.toContain(words);
  };
  const send = async (how: string, text: string) => {
    expect(w.now().replyBody.text).toContain(text);
    if (how === "shortcut") await key(false);
    else {
      const name = how === "done" ? en.reply.sendAndDone : en.write.send;
      await act(async () => within(w.el).getByRole("button", { name }).click());
    }
    expected.push({ text, at: now(), signed: true });
    if (!here.offline.value)
      await waitFor(
        () => w.now().replySendState(id).phase === "sent" && b.deliveries.length === expected.length,
        "sent",
      );
  };

  return { open, key, send, plan, now };
}

async function run(story: Story, path: string) {
  if (path.startsWith("letter")) return letterEdit(story, path);
  const { id, mount, device, b, at } = story;
  let w = story.w;
  let here = device;
  const rows = () => here.engine.read().list<EngineDraft>("draft");
  const original = () => rows().find((d) => d.body?.includes(words));
  const removed = path.startsWith("removed");
  let due = Date.parse(at);
  let second: string | undefined;
  const tab = path.startsWith("windows") ? await mount(device, device.name, true) : null;
  const expected: Delivery[] = [];
  for (const step of path.split(" ")) {
    const { open, key, send, plan, now } = actions(story, w, here, expected);
    if (["plan", "removed", "offline", "lost"].includes(step)) {
      if (removed) await act(async () => w.now().removeReplySig());
      if (path.includes("file")) await act(async () => w.now().setReplyAttachments([file]));
      if (path.includes("saved"))
        await waitFor(() => !!readReplyMeta(id, device.name).row?.rev, "saved first");
      if (step === "offline") here.offline.value = true;
      if (step === "lost") here.loseNextAnswer("/schedule");
      await plan(due, step === "lost", tab);
      if (step === "lost") {
        await waitFor(() => here.answers.some((a) => a.lost), "lost answer");
        here.offline.value = true;
      }
    } else if (["reload", "window", "phone", "desk"].includes(step)) {
      await w.unmount();
      await here.dispose();
      here = step === "reload" ? here : step === "desk" ? device : b.device(step);
      w = await mount(here, step === "window" ? device.name : here.name);
      if (due) {
        expect(w.el.textContent).toContain("A reply is scheduled for");
        expect(w.now().replyBody.text).toBe("");
        expect(w.now().heldReplyRow(id)).toBeNull();
      } else if (step === "desk") await actions(story, w, here, expected).send("send", words);
      else if (path === "plan cancel phone") expect(w.now().replySig.kind).toBe("following");
    } else if (step === "back" || step === "late") {
      if (step === "late") {
        b.clock.advance(AHEAD + 1000);
        vi.setSystemTime(b.clock.now());
        due = 0;
      }
      here.offline.value = false;
      await act(async () => {
        window.dispatchEvent(new Event("online"));
      });
      await waitFor(
        () => here.answers.some((a) => !a.lost && /\/(schedule|send-attempt)$/.test(a.path)),
        "replay",
      );
      await act(async () => here.pull());
      if (due)
        await waitFor(() => w.reports.some((r) => r.message.startsWith("Scheduled for")), "replayed plan");
      if (expected.length) await waitFor(() => w.now().replySendState(id).phase === "sent", "second sent");
      if (!due) {
        await waitFor(() => w.reports.some((r) => r.message.includes(en.write.later.past)), "refusal");
        expect(w.reports.filter((r) => r.message.includes(en.write.later.past))).toHaveLength(1);
        await open();
        expect(w.now().replyBody.text).toContain(words);
        await key(true);
        await rounds(4);
        expect(w.now().outgoingOf(id)).toBeNull();
      }
    } else if (step === "cancel" || step === "edit") {
      const d = original()!;
      await act(async () => (step === "edit" ? w.now().editScheduled(d) : w.now().cancelSchedule(d.id)));
      const notice = step === "edit" ? en.drafts.scheduledTakenBack : en.drafts.scheduleCancelled;
      await waitFor(() => w.reports.some((r) => r.message === notice), "taken back");
      due = 0;
      if (step === "cancel") {
        await act(async () => w.now().closeReply());
        await waitFor(() => !w.replyTo(), "closed");
        await open();
      }
      await waitFor(() => w.now().replyBody.text.includes(words), "restored");
      // The signature stands under the words again, as before the reply was planned.
      expect(w.now().replyBody.text).not.toContain(signature);
      expect(w.now().replySig.kind).toBe(removed ? "removed" : "following");
      if (path.includes("file")) expect(w.now().replyAttachments).toMatchObject([file]);
      if (step === "edit" && !second) {
        await act(async () =>
          w.now().onReplyBody({ text: w.now().replyBody.text + "\nBring gloves.", html: "" }),
        );
        due = Date.parse(at) + 1000;
        await plan(due);
      }
    } else if (step === "again") {
      due = now() + DAY;
      await plan(due);
    } else if (step === "change") {
      b.clock.advance(660000);
      vi.setSystemTime(b.clock.now());
      await act(async () =>
        w.now().onReplyBody({ text: w.now().replyBody.text + "\nBring gloves.", html: "" }),
      );
      await waitFor(() => !!original()?.body?.includes("gloves"), "edit saved");
    } else if (step.startsWith("second")) {
      second = await secondReply(story, w, here, second, step === "secondDraft");
      if (step === "second") await send("send", extra);
    } else if (step === "focus") await checkFocus(w);
    else if (!["file", "saved", "windows"].includes(step)) {
      if (due) {
        expect(w.now().replyBody.text).toBe("");
        await key(false);
        await act(async () => w.now().pressSendAndDone(id));
      } else await send(step, words);
    }
  }
  await verify(story, expected, due, removed, path, second);
}

it.each(paths)(
  "reply steps %s",
  async (path) => run(await letters(true, path === "plan cancel phone"), path),
  15000,
);
