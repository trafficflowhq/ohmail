// @vitest-environment jsdom
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { mailboxes } from "@trafficflow/db";
import { scheduledSendsList } from "@ohmail/client-engine";
import { scheduleLabel } from "@ohmail/app-logic/text/format";
import { readReplyMeta } from "@ohmail/app-logic/writing/mail-send";
import { DAY, draftRows, type Device } from "../../../test/_send-later-devices.js";
import { act, waitFor } from "./_draft-shell.js";
import { rounds } from "./_write-1-writing.js";
import { extra, file, letters, signature, words } from "./_reply-send-later.js";

type Story = Awaited<ReturnType<typeof letters>>;

const online = async (device: Device) => {
  device.offline.value = false;
  await act(async () => void window.dispatchEvent(new Event("online")));
};
const caughtUp = async (device: Device) => {
  await online(device);
  await act(async () => device.drain());
  await rounds(12);
};
const mine = async (b: Story["b"]) =>
  (await draftRows(b.db)).filter((d) => d.accountId === b.session.accountId);
const until = async (b: Story["b"], status: string) => {
  for (let i = 0; i < 300 && (await mine(b))[0]?.status !== status; i++) await rounds(4);
  expect(await mine(b)).toMatchObject([{ status }]);
};
const days = async (b: Story["b"], n: number) => {
  for (let day = 0; day < n; day++) {
    b.clock.advance(DAY);
    await b.pass();
  }
};

/** On another device: the saved reply is planned a day later, and with `cancel` taken off again; or it is sent. */
async function actElsewhere({ b, id, at, mount }: Story, how: "later" | "cancel" | "send") {
  const elsewhere = b.device("phone");
  const phone = await mount(elsewhere);
  const saved = (await mine(b))[0]!.id;
  await act(async () => phone.now().openDraft(phone.now().drafts.find((d) => d.id === saved)!));
  await rounds(6);
  b.clock.advance(2000);
  // The other device knows a file by its name only, and says so before it plans or sends without it.
  if (phone.now().missingReplyFiles.length > 0) await act(async () => phone.now().removeMissingReplyFiles());
  const later = new Date(Date.parse(at) + DAY).toISOString();
  await act(async () => phone.now().sendReply(id, how === "send" ? undefined : later));
  await until(b, how === "send" ? "sent" : "scheduled");
  if (how === "cancel") {
    b.clock.advance(2000);
    await act(async () => void (await elsewhere.engine.mutate({ kind: "draft_schedule_cancel", draftId: saved })));
    await until(b, "draft");
  }
  await phone.unmount();
}

describe("a planned reply whose save was never answered", () => {
  it.each([
    ["first", "later", 0],
    ["first", "cancel", 0],
    ["first", "send", 0],
    ["second", "later", 0],
    ["second", "cancel", 0],
    // Longer away than the server keeps the receipt of a save.
    ["first", "cancel", 2],
    ["first", "send", 2],
    ["second", "cancel", 2],
    ["second", "send", 2],
  ] as const)(
    "(%s save) does not overrule what happened to it elsewhere: %s, %i days away",
    async (save, how, away) => {
      const story = await letters(true);
      const { b, device, id, w, at: soon } = story;
      const at = new Date(Date.parse(soon) + away * DAY).toISOString();
      story.at = at;
      if (save === "second") {
        await waitFor(() => !!readReplyMeta(id, "desk").row?.rev, "saved", 500);
        await act(async () => w.now().onReplyBody({ text: `${words}\nBring gloves.`, html: "" }));
      }
      const before = device.answers.length;
      const [row] = await mine(b);
      device.loseNextAnswer(save === "first" ? "/drafts" : `/drafts/${row!.id}`);
      await act(async () => w.now().sendReply(id, at));
      await waitFor(() => device.answers.slice(before).some((a) => a.lost), "the save's answer was lost", 500);
      device.offline.value = true;
      await rounds(8);
      expect(await mine(b)).toMatchObject([{ status: "draft", sendAt: null }]);
      await actElsewhere(story, how);
      await days(b, away);
      await caughtUp(device);
      b.clock.advance(DAY);
      await b.pass();
      expect(b.deliveries).toHaveLength(how === "send" ? 1 : 0);
      await days(b, 2);
      expect(b.deliveries).toHaveLength(how === "cancel" ? 0 : 1);
    },
    30000,
  );

  it.each([
    ["a moment", 0],
    ["two days", 2],
  ] as const)("goes out when its first asking never arrived and nobody touched the draft for %s", async (_said, away) => {
    const { b, device, id, w, at: soon } = await letters(true);
    const at = new Date(Date.parse(soon) + away * DAY).toISOString();
    await waitFor(() => !!readReplyMeta(id, "desk").row?.rev, "saved", 500);
    await act(async () => device.pull());
    device.cutAt(/^\/drafts\//, "line");
    await act(async () => w.now().sendReply(id, at));
    await rounds(20);
    device.offline.value = true;
    await days(b, away);
    device.cutAt(null);
    await caughtUp(device);
    await until(b, "scheduled");
    await days(b, 3);
    expect(b.deliveries).toHaveLength(1);
  }, 30000);

  it("never saved anywhere, it is given back after two days and goes out once when it is tried again", async () => {
    const { b, device, id, w, at: soon } = await letters(true);
    const at = new Date(Date.parse(soon) + 3 * DAY).toISOString();
    device.cutAt(/^\/drafts$/, "line");
    await act(async () => w.now().sendReply(id, at));
    await rounds(20);
    device.offline.value = true;
    await days(b, 2);
    device.cutAt(null);
    await caughtUp(device);
    expect(await mine(b)).toEqual([]);
    const [kept] = device.engine.abandoned();
    expect(kept).toMatchObject({ refusedCode: null, error: { code: "outbox_expired" }, retryable: true });
    await act(async () => void (await device.engine.retryAbandoned(kept!.id)));
    await until(b, "scheduled");
    await days(b, 4);
    expect(b.deliveries).toHaveLength(1);
    expect(b.deliveries[0]!.text).toContain(words);
  }, 30000);

  it("is planned once when nothing else happened to it", async () => {
    const { b, device, id, w, at } = await letters(true);
    await waitFor(() => !!readReplyMeta(id, "desk").row?.rev, "saved", 500);
    await act(async () => w.now().onReplyBody({ text: extra, html: "" }));
    device.loseNextAnswer(`/drafts/${(await mine(b))[0]!.id}`);
    await act(async () => w.now().sendReply(id, at));
    await waitFor(() => device.answers.some((a) => a.lost), "the save's answer was lost", 500);
    b.clock.advance(1000);
    await caughtUp(device);
    await until(b, "scheduled");
    await days(b, 3);
    expect(b.deliveries).toHaveLength(1);
    expect(b.deliveries[0]!.text).toContain(extra);
  }, 30000);
});

it.each(["later", "cancel"] as const)(
  "a plan asked again does not overrule an act that reached the server just before it: %s",
  async (how) => {
    const story = await letters(true);
    const { b, device, id, w, at } = story;
    device.cutAt(/\/schedule$/, "line");
    await act(async () => w.now().sendReply(id, at));
    await waitFor(() => device.offline.value, "the line went", 500);
    device.cutAt(null);
    const [row] = await mine(b);
    let release = () => undefined as void;
    device.holdNextWrite(new Promise<void>((done) => (release = done)));
    const read = () => device.answers.filter((a) => a.method === "GET" && a.path === `/drafts/${row!.id}`).length;
    const before = read();
    await online(device);
    await waitFor(() => read() > before, "the draft was read", 500);
    await rounds(5);
    await actElsewhere(story, how);
    await act(async () => release());
    await caughtUp(device);
    await days(b, 1);
    expect(b.deliveries).toHaveLength(0);
    await days(b, 2);
    expect(b.deliveries).toHaveLength(how === "later" ? 1 : 0);
  },
  30000,
);

it.each(["later", "cancel"] as const)(
  "a plan whose file is still on its way does not overrule an act that reached the server first: %s",
  async (how) => {
    const story = await letters(true);
    const { b, device, id, w, at } = story;
    await waitFor(() => !!readReplyMeta(id, "desk").row?.rev, "saved", 500);
    await act(async () => w.now().setReplyAttachments([file]));
    let release = () => undefined as void;
    let asked = false;
    const gate = new Promise<void>((done) => (release = done));
    device.holdNextWrite({ then: (...on: Parameters<typeof gate.then>) => ((asked = true), gate.then(...on)) } as Promise<void>, /\/schedule/);
    await act(async () => w.now().sendReply(id, at));
    await waitFor(() => asked, "the file is on its way", 500);
    await actElsewhere(story, how);
    await act(async () => release());
    await caughtUp(device);
    await days(b, 1);
    expect(b.deliveries).toHaveLength(0);
    await days(b, 2);
    expect(b.deliveries).toHaveLength(how === "later" ? 1 : 0);
  },
  30000,
);

it("a plan whose answer was lost and which was cancelled elsewhere is not said to be scheduled", async () => {
  const { b, device, id, w, at, mount } = await letters(true);
  device.loseNextAnswer("/schedule");
  await act(async () => w.now().sendReply(id, at));
  await waitFor(() => device.answers.some((a) => a.lost), "the answer was lost", 500);
  device.offline.value = true;
  await until(b, "scheduled");
  const phone = await mount(b.device("phone"));
  b.clock.advance(1000);
  await act(async () => phone.now().cancelSchedule((await mine(b))[0]!.id));
  await until(b, "draft");
  await phone.unmount();
  await caughtUp(device);
  expect(w.reports).toEqual([]);
  expect(device.engine.abandoned()).toEqual([]);
  await days(b, 2);
  expect(b.deliveries).toHaveLength(0);
}, 30000);

it.each([
  ["the draft", /^\/drafts\/[^/]+$/],
  ["the changes", /^\/sync/],
] as const)("too late, and %s cannot be read: the draft opens with the last words and the file", async (what, cut) => {
  const { b, device, id, w, mount } = await letters(true);
  const HOUR = DAY / 24;
  const at = new Date(b.clock.now().getTime() + HOUR).toISOString();
  // A plan of a saved reply reads its draft first and waits while it cannot; a new one is saved and refused.
  if (what === "the changes") await waitFor(() => !!readReplyMeta(id, "desk").row?.rev, "saved", 500);
  device.offline.value = true;
  await act(async () => {
    w.now().onReplyBody({ text: extra, html: "" });
    w.now().setReplyAttachments([file]);
  });
  await act(async () => w.now().sendReply(id, at));
  await waitFor(() => !w.replyTo(), "outbox took the words", 400);
  b.clock.advance(HOUR + 1000);
  vi.setSystemTime(b.clock.now());
  device.cutAt(cut);
  await caughtUp(device);
  await act(async () => w.now().openReply(id));
  await rounds(10);
  expect(w.now().replyBody.text).toBe(extra);
  expect(w.now().replyAttachments).toMatchObject([{ filename: file.filename }]);
  device.cutAt(null);
  // Later than the refusal, as every opening is.
  b.clock.advance(1000);
  await w.unmount();
  // The closing page's last save is answered.
  await rounds(20);
  await device.dispose();
  const again = await mount(device);
  await rounds(10);
  await act(async () => device.pull());
  await rounds(15);
  await act(async () => again.now().sendReply(id));
  await act(async () => device.drain());
  await waitFor(() => b.deliveries.length > 0, "sent", 500);
  expect(b.deliveries).toMatchObject([{ attachments: [{ filename: file.filename }] }]);
  expect(b.deliveries[0]!.text).toContain(extra);
  expect(b.deliveries[0]!.text).not.toContain(words);
}, 30000);

it.each(["removed", "edited", "following"] as const)(
  "refused for its file, a reply opens again with the signature it had: %s",
  async (kind) => {
    const { b, device, id, w, at, other } = await letters(true);
    const limit = (bytes: number | null) =>
      b.db.update(mailboxes).set({ smtpMaxSizeBytes: bytes }).where(eq(mailboxes.id, other));
    await act(async () => {
      if (kind === "edited") w.now().onReplySig({ kind, text: "My initials" });
      if (kind === "removed") w.now().removeReplySig();
      w.now().setReplyAttachments([file]);
    });
    await limit(1000);
    const said = w.reports.length;
    await act(async () => w.now().sendReply(id, at));
    await waitFor(() => w.reports.length > said, "refused", 500);
    await act(async () => device.drain());
    expect(device.answers.some((a) => a.path.endsWith("/schedule-with-files") && a.status === 413)).toBe(true);
    await limit(null);
    await act(async () => w.now().openReply(id));
    await rounds(10);
    expect(w.now().replyBody.text).toContain(words);
    expect(w.now().replyAttachments).toHaveLength(1);
    await act(async () => w.now().sendReply(id));
    await waitFor(() => b.deliveries.length > 0, "sent", 500);
    const [sent] = b.deliveries;
    expect(sent!.text.split("My initials").length - 1).toBe(kind === "edited" ? 1 : 0);
    expect(sent!.text.split(signature).length - 1).toBe(kind === "following" ? 1 : 0);
  },
  30000,
);

describe("taking back a planned reply while Edit waits for files", () => {
  async function waiting() {
    const { b, device, id, w, at } = await letters(true);
    await act(async () => w.now().setReplyAttachments([file]));
    await act(async () => w.now().sendReply(id, at));
    const shown = () => scheduledSendsList(device.engine.read())[0]!;
    await waitFor(() => !!shown()?.scheduleRevision && !w.replyTo(), "booked with files", 500);
    const first = shown();
    const fetch = device.engine.fetchScheduledFiles.bind(device.engine);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(device.engine, "fetchScheduledFiles").mockImplementationOnce(async (row) => {
      const files = await fetch(row);
      await gate;
      return files;
    });
    return { b, device, w, first, shown, release };
  }

  it("takes back the same booking when sync supplies its missing revision", async () => {
    const { b, w, first, release } = await waiting();
    const { scheduleRevision: _unknown, ...beforeSync } = first;
    await act(async () => w.now().editScheduled(beforeSync));
    await act(async () => release());
    await until(b, "draft");
    await days(b, 1);
    expect(b.deliveries).toHaveLength(0);
  }, 30000);

  it.each(["Cancel", "Edit", "no new press", "queued Cancel"])("a replacement followed by %s", async (press) => {
    const { b, device, w, first, shown, release } = await waiting();
    if (press === "queued Cancel") {
      device.offline.value = true;
      await act(async () => w.now().cancelSchedule(first.id));
      await waitFor(() => !shown(), "queued cancellation");
    } else {
      await act(async () => w.now().editScheduled(first));
    }
    const phone = b.device("phone");
    await phone.open();
    const draftId = first.id;
    expect((await phone.engine.mutate({ kind: "draft_schedule_cancel", draftId })).status).toBe("confirmed");
    const sendAt = new Date(Date.parse(first.sendAt!) + DAY).toISOString();
    const booked = await phone.engine.mutate({
      kind: "mail_send", draftId, inReplyTo: first.inReplyToMessageId!, mailboxId: first.mailboxId,
      subject: first.subject, body: words, to: first.to, sendAt, attachments: [file],
    });
    expect(booked.status).toBe("confirmed");
    if (press === "queued Cancel") {
      device.offline.value = false;
      await act(async () => device.flush());
    } else {
      await act(async () => device.pull());
    }
    expect(shown().sendAt).toBe(sendAt);
    expect(shown().scheduleRevision).not.toBe(first.scheduleRevision);
    if (press === "no new press" || press === "queued Cancel") {
      await act(async () => release());
      const when = scheduleLabel(sendAt, new Date());
      await waitFor(() => w.reports.some((r) => r.message.includes(when)), "the replacement time");
      expect(shown().sendAt).toBe(sendAt);
      return;
    }
    await act(async () => {
      if (press === "Cancel") w.now().cancelSchedule(draftId);
      else w.now().editScheduled(shown());
    });
    await until(b, "draft");
    await act(async () => release());
    await days(b, 2);
    expect(b.deliveries).toHaveLength(0);
    expect(device.answers.filter((a) => a.method === "DELETE" && a.path.endsWith("/schedule"))).toHaveLength(1);
  }, 30000);
});
