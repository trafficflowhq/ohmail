import type { EngineDraft } from "@ohmail/wire";
import { Blob as NodeBlob } from "node:buffer";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { eq } from "drizzle-orm";
import { messages, threads } from "@trafficflow/db";
import { readReplyMeta } from "@ohmail/app-logic/writing/mail-send";
import { resetComposerForTest } from "@ohmail/app-logic/writing/compose";
import { seedBody, seedMailbox, seedMessage, seedThread } from "../../../packages/api/test/helpers.js";
import { draftRows, DAY, makeBench, type Bench, type Device } from "../../../test/_send-later-devices.js";
import { act, ROSTER, stubDom, waitFor } from "./_draft-shell.js";
import { mountWriting, rounds, unmountWritings } from "./_write-1-writing.js";

let bench: Bench | undefined;
let shared: Bench["db"] | undefined;
export const words = "The kiln is ready.";
export const signature = "River pottery";
export const subject = "Glaze samples";
export const sender = "studio@river.example";
export const parent = "letter@kiln.example";
export const root = "start@kiln.example";
export const audience = { to: "lee@kiln.example", cc: "pat@kiln.example", bcc: "sam@kiln.example" };
export const file = { filename: "sample.txt", contentBase64: "b2s=", contentType: "text/plain" };

beforeEach(() => {
  stubDom();
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal("Blob", NodeBlob);
});
afterEach(async () => {
  await unmountWritings();
  resetComposerForTest();
  await bench?.close();
  bench = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** How far ahead the letter is planned: within the day a server remembers a save whose answer was lost. */
export const AHEAD = (DAY / 24) * 20;

export async function letters(docked = false, linked = false) {
  const b = (bench = await makeBench(undefined, true, shared));
  shared = b.db;
  const { db, mailboxId, clock } = b;
  const { accountId } = b.session;
  vi.setSystemTime(clock.now());
  const threadId = await seedThread(db, { accountId, subject });
  const { id } = await seedMessage(db, {
    accountId,
    mailboxId,
    threadId,
    subject,
    fromAddress: "kit@kiln.example",
    folder: "INBOX",
    date: clock.now(),
    arrivedAt: clock.now(),
  });
  await seedBody(db, { messageId: id, text: "Any news?" });
  await db.update(messages).set({ messageIdHeader: parent }).where(eq(messages.id, id));
  await db.update(threads).set({ rootMessageIdHeader: root }).where(eq(threads.id, threadId));
  const other = await seedMailbox(db, { accountId, address: sender });
  const mount = async (device: Device, scope = device.name, opened = false) => {
    if (!opened) await device.open();
    const w = await mountWriting({
      account: { engine: device.engine, mailboxId },
      scope,
      hash: "#/ohbox",
      sheet: [id],
      docked,
      view: docked,
      undoSendMs: docked ? 0 : 5000,
      signatures: { [other]: signature },
      signaturesHtml: linked ? { [other]: '<p><a href="https://river.example">River pottery</a></p>' } : {},
      asked: {
        rows: () => [
          { ...ROSTER[0]!, id: mailboxId },
          { ...ROSTER[0]!, id: other, address: sender },
        ],
        answer: () => new Promise(() => undefined),
      },
    });
    await act(async () => w.now().openReply(id));
    await rounds(4);
    return w;
  };
  const device = b.device("desk");
  const w = await mount(device);
  await act(async () => {
    w.now().setReplyFromId(other);
    w.now().setReplyEnvelope(audience);
    w.now().onReplySubject(subject);
    w.now().onReplyBody({ text: words, html: "" });
  });
  return { b, device, id, w, other, mount, at: new Date(clock.now().getTime() + AHEAD).toISOString() };
}

export const extra = "The blue glaze is dry.";
export type Story = Awaited<ReturnType<typeof letters>>;

export async function secondReply(
  { b, id, other, mount }: Story,
  w: Story["w"],
  here: Story["device"],
  saved: string | undefined,
  phone: boolean,
) {
  const writer = phone ? await mount(b.device("phone")) : w;
  if (saved) {
    await act(async () => w.now().closeReply());
    await act(async () => w.now().openDraft(here.engine.read().get<EngineDraft>("draft", saved)!));
    await rounds(4);
    expect(w.now().openReplyRow).toBe(saved);
    expect(w.now().replyFromId).toBe(other);
  } else {
    await act(async () => {
      writer.now().setReplyFromId(other);
      writer.now().onReplyBody({ text: extra, html: "" });
    });
    if (phone) {
      await act(async () => writer.now().closeReply());
      await waitFor(() => !!readReplyMeta(id, "phone").row?.rev, "phone draft saved");
      await writer.unmount();
      await act(async () => here.pull());
      return readReplyMeta(id, "phone").row!.id;
    }
  }
  expect(writer.now().replySig.kind).toBe("following");
  return saved;
}

export async function verify(
  story: Story,
  expected: { text: string; at: number; signed: boolean }[],
  due: number,
  removed: boolean,
  path: string,
  second?: string,
) {
  const { b } = story;
  await waitFor(() => b.deliveries.length === expected.length, "immediate deliveries");
  if (due) {
    b.clock.advance(due - b.clock.now().getTime() - 1);
    await b.pass();
    expect(b.deliveries).toHaveLength(expected.length);
    expected.push({ text: words, at: due, signed: !removed });
    b.clock.advance(1);
  }
  await b.pass();
  b.clock.advance(3 * DAY);
  await b.pass();
  expect(b.times).toEqual(expected.map((letter) => letter.at));
  for (const [index, letter] of expected.entries()) {
    const sent = b.deliveries[index]!;
    expect(sent.text).toContain(letter.text);
    expect(sent.text).not.toContain(letter.text === extra ? words : extra);
    expect(sent.text.split(signature)).toHaveLength(letter.signed ? 2 : 1);
    if (path.includes("file")) expect(sent.attachments).toMatchObject([{ filename: file.filename }]);
    if (path.includes("change") || (path.includes("edit") && !second && letter.text === words))
      expect(sent.text).toContain("Bring gloves.");
  }
  const rows = (await draftRows(b.db)).filter((d) => d.accountId === b.session.accountId);
  expect(rows.filter((d) => d.body.includes(words))).toHaveLength(1);
  if (second) expect(rows.find((d) => d.id === second)).toMatchObject({ status: "sent" });
  if (!expected.some((letter) => letter.text === words))
    expect(rows.find((d) => d.body.includes(words))).toMatchObject({
      status: "draft",
      sendAt: null,
      inReplyToMessageId: story.id,
    });
}
