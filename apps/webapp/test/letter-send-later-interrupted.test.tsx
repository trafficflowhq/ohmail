// @vitest-environment jsdom
import { Blob as NodeBlob } from "node:buffer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineDraft } from "@ohmail/wire";
import { resetComposerForTest } from "@ohmail/app-logic/writing/compose";
import { loadForwardSources, withForwardFiles } from "../../../packages/app-logic/src/writing/forward-selection.js";
import { seedMessage } from "../../../packages/api/test/helpers.js";
import { DAY, draftRows, makeBench, type Bench, type Device } from "../../../test/_send-later-devices.js";
import { act, stubDom, waitFor } from "./_draft-shell.js";
import { mountWriting, rounds, unmountWritings } from "./_write-1-writing.js";

let bench: Bench | undefined;
let shared: Bench["db"] | undefined;
const words = "The kiln is ready.";
const extra = "The blue glaze is dry.";
const file = { filename: "sample.txt", contentBase64: "b2s=", contentType: "text/plain" };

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

/** A new letter scheduled, its draft saved, and the line gone before the appointment could be asked for. */
async function interrupted(withFile = false, lost = false, from: "schedule" | "start" = "schedule", ahead = 20, forwards = false) {
  const b = (bench = await makeBench(undefined, true, shared));
  shared = b.db;
  vi.setSystemTime(b.clock.now());
  const at = new Date(b.clock.now().getTime() + (DAY / 24) * ahead).toISOString();
  const mount = async (device: Device, opened = false) => {
    if (!opened) await device.open();
    const w = await mountWriting({
      account: { engine: device.engine, mailboxId: b.mailboxId },
      scope: device.name,
      hash: "#/compose",
    });
    await rounds(4);
    return w;
  };
  const device = b.device("desk");
  const w = await mount(device);
  let files: Pick<ReturnType<typeof w.now>["compose"], "attachments" | "forwardSources"> = withFile ? { attachments: [file] } : {};
  if (forwards) {
    const { id } = await seedMessage(b.db, { accountId: b.session.accountId, mailboxId: b.mailboxId });
    const sources = [{ id, subject: "Glaze", filename: "Glaze.eml", sender: "Kiln" }];
    const original = async () => new File(["Subject: Glaze\r\n\r\nsample"], "Glaze.eml");
    const originals = await loadForwardSources(sources, 10_000, original, () => true);
    files = withForwardFiles(sources, [...originals!, ...(withFile ? [file] : [])]);
  }
  await act(async () =>
    w.now().onComposeFields({
      ...w.now().compose,
      to: "lee@kiln.example",
      subject: "Glaze samples",
      body: words,
      ...files,
    }),
  );
  if (lost) device.loseNextAnswer("/schedule");
  else if (from === "start") device.cutAt(/\/drafts$/, "line");
  else device.cutAt(/\/schedule(-with-files)?$/, "line");
  await act(async () => w.now().sendCompose(at));
  await waitFor(() => (lost ? device.answers.some((a) => a.lost) : device.offline.value), "the line went", 400);
  device.offline.value = true;
  await rounds(20);
  const mine = async () => (await draftRows(b.db)).filter((d) => d.accountId === b.session.accountId);
  expect(await mine()).toMatchObject(from === "start" ? [] : [{ status: lost ? "scheduled" : "draft" }]);
  const saved = (await mine())[0]?.id ?? "";
  const until = async (done: (row: Awaited<ReturnType<typeof mine>>[number] | undefined) => boolean) => {
    const row = async () => (await mine()).find((d) => d.id === saved);
    for (let i = 0; i < 300 && !done(await row()); i++) await rounds(4);
    expect(done(await row())).toBe(true);
  };
  const elsewhere = b.device("phone");
  await elsewhere.open();
  await act(async () => elsewhere.pull());
  const back = async () => {
    device.offline.value = false;
    await act(async () => void window.dispatchEvent(new Event("online")));
    await act(async () => device.drain());
    await rounds(40);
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
  /** The phone opens the saved draft in its own editor. */
  const onThePhone = async () => {
    const phone = await mount(elsewhere, true);
    await act(async () => phone.now().openDraft(phone.now().drafts.find((d) => d.id === saved)!));
    await rounds(20);
    return phone;
  };
  return { b, at, w, files, device, elsewhere, mount, mine, saved, until, back, days, kept, onThePhone };
}

const NOT_SENT_CHANGED = "Not sent. Review edits from another window or device before sending.";
const LOOK_FIRST = expect.stringMatching(/may have gone already\. Look in Sent and under Scheduled/);

describe("a new letter saved when the line went, before it was scheduled", () => {
  it.each([false, true])("is scheduled once when nothing else happened to it (a file: %s)", async (withFile) => {
    const { b, back, until, days, kept } = await interrupted(withFile);
    await back();
    await until((row) => row?.status === "scheduled");
    expect(kept()).toBeUndefined();
    await days(3);
    expect(b.deliveries).toHaveLength(1);
    expect(b.deliveries[0]!.text).toContain(words);
    expect(b.deliveries[0]!.attachments ?? []).toHaveLength(withFile ? 1 : 0);
  }, 20000);

  it.each(["cancelled", "left"])("keeps to the later appointment made elsewhere and %s there", async (how) => {
    const { b, at, w, device, saved, until, elsewhere, back, days, onThePhone } = await interrupted();
    const planned = new Date(Date.parse(at) + DAY).toISOString();
    b.clock.advance(1000);
    const phone = await onThePhone();
    await act(async () => phone.now().sendCompose(planned));
    await until((d) => d?.status === "scheduled");
    if (how === "cancelled") {
      await act(async () => void (await elsewhere.engine.mutate({ kind: "draft_schedule_cancel", draftId: saved })));
      await until((d) => d?.status === "draft");
    }
    await back();
    await days(1);
    expect(b.deliveries).toHaveLength(0);
    await days(2);
    expect(b.deliveries).toHaveLength(how === "left" ? 1 : 0);
    await until((d) => d?.status === (how === "left" ? "sent" : "draft"));
    // The same words stand planned elsewhere: offered here once more, they would go twice.
    if (how === "left") expect([w.reports, w.now().compose.body, device.engine.abandoned()]).toEqual([[], "", []]);
  }, 20000);

  it.each(["here", "elsewhere"])("saved again unchanged %s, is scheduled as asked", async (where) => {
    const { b, w, device, elsewhere, mine, saved, until, back, days, kept } = await interrupted(true);
    const from = where === "here" ? b.device("window") : elsewhere;
    if (from !== elsewhere) await from.open();
    for (let i = 0; i < 2; i++) {
      b.clock.advance(1000);
      await act(async () => void (await from.engine.mutate({ kind: "draft_save", draftId: saved, body: words } as never)));
    }
    await back();
    await until((d) => d?.status === "scheduled");
    expect([kept(), w.reports.map((x) => x.message)]).toEqual([undefined, [expect.stringMatching(/^Scheduled for/)]]);
    await days(3);
    expect(b.deliveries).toMatchObject([{ attachments: [{ filename: file.filename }] }]);
    expect(await mine()).toHaveLength(1);
    expect(device.engine.abandoned()).toEqual([]);
  }, 20000);

  it.each([false, true])("never saved anywhere, still goes after a day without a connection (a file: %s)", async (withFile) => {
    const { b, w, mine, back, days } = await interrupted(withFile, false, "start", 96);
    b.clock.advance(DAY);
    await back();
    for (let i = 0; i < 100 && (await mine())[0]?.status !== "scheduled"; i++) await rounds(4);
    expect(await mine()).toMatchObject([{ status: "scheduled" }]);
    expect(w.reports.map((x) => x.message)).toEqual([expect.stringMatching(/^Scheduled for/)]);
    await days(5);
    expect(b.deliveries).toHaveLength(1);
    expect(b.deliveries[0]!.attachments ?? []).toHaveLength(withFile ? 1 : 0);
  }, 20000);

  it.each(["goes", "stays unclear"])("on its way from elsewhere, waits here until it %s", async (end) => {
    const { b, w, device, until, back, days, onThePhone } = await interrupted();
    const phone = await onThePhone();
    if (end !== "goes") b.deliveries.push = () => { throw new Error("the line broke while the letter was handed over"); };
    else b.holdTheDoor.value = true;
    await act(async () => void phone.now().sendCompose());
    if (end === "goes") {
      await b.atTheDoor();
      await back();
      expect([w.reports, w.now().compose.body]).toEqual([[], words]);
      // The server answered, so however long it takes this is a wait and no lost line.
      expect(device.engine.pendingMutations()).toMatchObject([{ lastError: { code: "send_in_flight" } }]);
      b.openTheDoor();
    }
    await until((d) => d?.status === (end === "goes" ? "sent" : "unverified"));
    b.clock.advance(DAY / 24);
    await back();
    if (end === "goes") expect([w.reports, w.now().compose.body, device.engine.abandoned()]).toEqual([[], "", []]);
    else {
      expect(w.now().compose.body).toBe(words);
      expect(w.reports.map((x) => x.message)).toEqual([LOOK_FIRST]);
      await act(async () => w.now().sendCompose());
      await rounds(100);
    }
    await days(3);
    expect(b.deliveries).toHaveLength(end === "goes" ? 1 : 0);
  }, 20000);

  it.each([false, true])(
    "forwards a letter and was planned elsewhere, closes here and goes once (a file of its own too: %s)",
    async (withFile) => {
      const { b, at, w, elsewhere, saved, until, back, days, kept, files } = await interrupted(
        withFile, false, "schedule", 20, true,
      );
      const planned = new Date(Date.parse(at) + DAY).toISOString();
      const { subject, to } = elsewhere.engine.read().get<EngineDraft>("draft", saved)!;
      const { mailboxId } = b;
      const letter = { mailboxId, inReplyTo: null, threadId: null, draftId: saved, subject, to, cc: [], bcc: [], body: words };
      await act(async () => void elsewhere.engine.mutate({ kind: "mail_send", ...letter, attachments: files.attachments ?? [], sendAt: planned }));
      await act(async () => elsewhere.drain());
      await until((d) => d?.status === "scheduled");
      await back();
      expect([kept(), w.reports, w.now().compose.body]).toEqual([undefined, [], ""]);
      await days(4);
      expect(b.deliveries).toHaveLength(1);
      expect(b.deliveries[0]!.attachments ?? []).toHaveLength(withFile ? 2 : 1);
    },
    20000,
  );

  it("sent from elsewhere with its file, is said to have perhaps gone, stays whole here and goes once", async () => {
    const { b, w, until, back, days, onThePhone } = await interrupted(true);
    const phone = await onThePhone();
    await act(async () =>
      phone.now().onComposeFields({ ...phone.now().compose, missingAttachmentNames: [], attachments: [file] }),
    );
    await act(async () => void phone.now().sendCompose());
    await until((d) => d?.status === "sent");
    await back();
    expect(w.reports.map((x) => x.message)).toEqual([LOOK_FIRST]);
    expect([w.now().compose.body, w.now().compose.attachments?.length]).toEqual([words, 1]);
    await act(async () => w.now().sendCompose());
    await rounds(100);
    await days(3);
    expect(b.deliveries).toHaveLength(1);
  }, 20000);

  it.each(["without its file", "with another file of its name"])(
    "planned elsewhere for the same time %s, is not said to be scheduled here",
    async (how) => {
      const { b, at, w, until, back, days, onThePhone } = await interrupted(true);
      const replaced = how !== "without its file";
      b.clock.advance(1000);
      const phone = await onThePhone();
      const attachments = replaced ? [{ ...file, contentBase64: "bmV3" }] : [];
      await act(async () =>
        phone.now().onComposeFields({ ...phone.now().compose, missingAttachmentNames: [], attachments }),
      );
      await act(async () => phone.now().sendCompose(at));
      await until((d) => d?.status === "scheduled");
      await back();
      // It stands as it was left there, and nothing says that it was planned as it is here.
      expect([w.reports, w.now().compose.body, w.now().compose.attachments ?? []]).toEqual([[], "", []]);
      await days(3);
      expect(b.deliveries).toHaveLength(1);
      expect(b.deliveries[0]!.attachments ?? []).toHaveLength(replaced ? 1 : 0);
    },
    20000,
  );

  it("changed elsewhere, does not go with the older words", async () => {
    const { b, w, saved, until, elsewhere, back, days } = await interrupted(true);
    b.clock.advance(1000);
    await act(async () => void (await elsewhere.engine.mutate({ kind: "draft_save", draftId: saved, body: extra } as never)));
    await until((d) => d?.body === extra);
    await back();
    await days(3);
    expect(b.deliveries).toHaveLength(0);
    expect(w.reports.map((x) => x.message)).toEqual([NOT_SENT_CHANGED]);
    expect(w.now().compose).toMatchObject({ body: words, attachments: [{ filename: file.filename }] });
    await until((d) => d?.body === extra && d.status === "draft");
  }, 20000);

  it("deleted elsewhere, does not go and stays whole here", async () => {
    const { b, w, saved, until, elsewhere, back, days } = await interrupted(true);
    await act(async () => void (await elsewhere.engine.mutate({ kind: "draft_discard", draftId: saved } as never)));
    await until((d) => d === undefined);
    await back();
    await days(3);
    expect(b.deliveries).toHaveLength(0);
    expect(w.reports.map((x) => x.message)).toEqual([expect.stringContaining("Not sent.")]);
    expect(w.now().compose).toMatchObject({ body: words, attachments: [{ filename: file.filename }] });
  }, 20000);
});

it("a new letter whose answer was lost and which was cancelled elsewhere is not said to be scheduled", async () => {
  const { b, w, device, saved, until, elsewhere, back, days } = await interrupted(false, true);
  b.clock.advance(1000);
  await act(async () => void (await elsewhere.engine.mutate({ kind: "draft_schedule_cancel", draftId: saved })));
  await until((d) => d?.status === "draft");
  await back();
  expect(w.reports).toEqual([]);
  expect(device.engine.abandoned()).toEqual([]);
  await days(2);
  expect(b.deliveries).toHaveLength(0);
  await until((d) => d?.status === "draft" && d.body === words);
}, 20000);

it.each(["alone", "planned", "cancelled", "changed", "deleted"] as const)(
  "the app closed before the line was back, the letter %s elsewhere",
  async (how) => {
    const { b, w, at, device, mount, saved, until, elsewhere, back, days, onThePhone } = await interrupted(how !== "cancelled" && how !== "planned");
    await act(async () => w.unmount());
    await rounds(20);
    b.clock.advance(1000);
    if (how === "cancelled" || how === "planned") {
      const phone = await onThePhone();
      await act(async () => phone.now().sendCompose(new Date(Date.parse(at) + DAY).toISOString()));
      await until((d) => d?.status === "scheduled");
      if (how === "cancelled")
        await act(async () => void (await elsewhere.engine.mutate({ kind: "draft_schedule_cancel", draftId: saved })));
    } else if (how === "changed")
      await act(async () => void (await elsewhere.engine.mutate({ kind: "draft_save", draftId: saved, body: extra } as never)));
    else if (how === "deleted")
      await act(async () => void (await elsewhere.engine.mutate({ kind: "draft_discard", draftId: saved } as never)));
    await until((d) => (how === "deleted" ? d === undefined : d?.status === (how === "planned" ? "scheduled" : "draft")));
    await device.restart();
    const again = await mount(device, true);
    await back();
    // Nobody was waiting for the answer: what did not go is told, and stays whole among the changes not saved.
    const left = { alone: null, planned: null, cancelled: "draft_changed", changed: "draft_changed", deleted: "not_found" }[how];
    if (left === null) expect(device.engine.abandoned()).toEqual([]);
    else
      expect(device.engine.abandoned()).toMatchObject([
        { retryable: false, error: { code: left }, mutation: { kind: "mail_send", sendAt: at, body: words } },
      ]);
    expect(again.reports).toHaveLength(left === null ? 0 : 1);
    if (left !== null) expect(again.now().compose.body).toBe(words);
    await days(3);
    expect(b.deliveries).toHaveLength(how === "alone" || how === "planned" ? 1 : 0);
  },
  20000,
);
