import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { OpenSendAdapter, OutboundMessage } from "@trafficflow/core";
import { bindDb, DRAFT_FILE_PIECE_BYTES, drafts, scheduledSendFiles } from "@trafficflow/db";
import { runScheduledSendPass, runSendReconcilePass } from "@trafficflow/services";
import { DAY, sha, world } from "./_draft-files-world.js";

/** A LETTER WITH THE FILES THE SERVER HOLDS FOR ITS DRAFT: exactly those it was pressed with, or none at all leave. */
function server(answers: { fails?: () => Error | null; inSent?: () => boolean } = {}) {
  const sent: OutboundMessage[] = [];
  const open: OpenSendAdapter = async () => ({
    async send(msg: OutboundMessage) {
      const failure = answers.fails?.() ?? null;
      if (failure) throw failure;
      sent.push(msg);
      return { providerMessageId: msg.messageId! };
    },
    async messageInSent() { return answers.inSent?.() ?? false; },
    async close() { /* nothing is held */ },
  });
  return { sent, open };
}

async function writer(mail: ReturnType<typeof server>, opts: Parameters<typeof world>[0] = {}) {
  const w = await world({ ...opts, sendAdapter: mail.open });
  const p = await w.person();
  const letter = async (body = "words"): Promise<string> =>
    (await p.call("POST", "/drafts", { mailboxId: p.mailboxId, subject: "s", body, to: [{ name: null, address: "you@people.test" }] })).body.id;
  const send = (draftId: string, body: unknown, key: string = randomUUID()) => p.call("POST", `/drafts/${draftId}/send`, body, w.deps, { "idempotency-key": key });
  const status = async (id: string) => (await w.db.select().from(drafts).where(eq(drafts.id, id)))[0]!;
  return { ...w, p, letter, send, status };
}
const inline = (bytes: Uint8Array, filename = "here.txt") => ({ filename, contentType: "text/plain", contentBase64: Buffer.from(bytes).toString("base64") });
const carried = (msg: OutboundMessage | undefined) => (msg?.attachments ?? []).map((a) => [a.filename, Buffer.from(a.content).toString("hex")]);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

describe("Send with the draft's files as the press saw them", () => {
  it("carries them byte for byte in the order named, past the host's limit for a request, and then lets them go", async () => {
    const mail = server();
    const w = await writer(mail, { surfaceMaxTotalBytes: 1_000 });
    const draftId = await w.letter();
    const [a, b, own] = [randomBytes(2 * DRAFT_FILE_PIECE_BYTES + 7), randomBytes(30), randomBytes(20)];
    const [first, second] = [await w.p.whole(draftId, b), randomUUID()];
    await w.p.announce(draftId, second, a, "big.pdf");
    for (const n of [0, 1, 2]) await w.p.piece(draftId, second, a, n);
    const key = randomUUID();
    const byId = new Map((await w.p.seen(draftId)).map((f) => [f.id, f]));
    // Named the other way round than the draft holds them, to show the order named is the order carried.
    const body = { attachments: [inline(own)], ifContentRevision: { files: [byId.get(second)!, byId.get(first)!] } };
    expect(await w.send(draftId, body, key)).toMatchObject({ status: 200, body: { status: "sent" } });
    expect(carried(mail.sent[0])).toEqual([["here.txt", hex(own)], ["big.pdf", hex(a)], ["plan.pdf", hex(b)]]);
    for (const id of [first, second]) expect(await w.row(id)).toMatchObject({ dekEnc: null, filename: "" });
    expect((await w.p.call("GET", `/drafts/${draftId}`)).body.files).toBeUndefined();
    // The answer was lost: the same press is told of the letter that went, not that its files are gone.
    expect(await w.send(draftId, body, key)).toMatchObject({ status: 200, body: { status: "sent" } });
    expect(mail.sent).toHaveLength(1);
  });

  it.each(["one more there", "one gone", "one not whole yet", "one of another letter"])("sends nothing when the press and the draft disagree: %s", async (how) => {
    const mail = server();
    const w = await writer(mail);
    const [draftId, other] = [await w.letter(), await w.letter("other words")];
    await w.p.whole(draftId);
    let refs = await w.p.seen(draftId);
    if (how === "one more there") await w.p.whole(draftId);
    if (how === "one gone") await w.p.call("DELETE", `/drafts/${draftId}/files/${refs[0]!.id}`);
    if (how === "one not whole yet") { await w.p.announce(draftId, randomUUID(), 5); refs = await w.p.seen(draftId); }
    if (how === "one of another letter") { await w.p.whole(other); refs = [...refs, ...(await w.p.seen(other))]; }
    expect(await w.send(draftId, { ifContentRevision: { files: refs } })).toMatchObject({ status: 409, body: { error: { code: "draft_files_changed" } } });
    if (how !== "one gone") expect((await w.send(draftId, { ifContentRevision: { files: [] } })).status).toBe(409);
    expect([mail.sent.length, (await w.status(draftId)).status]).toEqual([0, "draft"]);
  });

  it("an app that names no files is stopped while the draft has one it does not carry itself, now and for later", async () => {
    const mail = server();
    const w = await writer(mail);
    const [draftId, plain] = [await w.letter(), await w.letter("no files")];
    const bytes = randomBytes(10);
    const id = await w.p.whole(draftId, bytes);
    const unseen = { status: 409, body: { error: { code: "draft_files_unseen" } } };
    const sendAt = new Date(w.clock.now().getTime() + DAY).toISOString();
    const other = inline(randomBytes(10), "plan.pdf");
    expect(await w.send(draftId, {})).toMatchObject(unseen);
    expect(await w.send(draftId, { attachments: [other] })).toMatchObject(unseen);
    expect(await w.p.call("POST", `/drafts/${draftId}/schedule`, { sendAt })).toMatchObject(unseen);
    expect(await w.p.call("POST", `/drafts/${draftId}/schedule-with-files`, { sendAt, attachments: [other] })).toMatchObject(unseen);
    expect([mail.sent.length, (await w.status(draftId)).status, (await w.row(id)).dekEnc === null]).toEqual([0, "draft", false]);
    // One that attached the same file itself carries it, and a letter without files on the server is asked nothing.
    expect((await w.send(draftId, { attachments: [inline(bytes, "plan.pdf")] })).body.status).toBe("sent");
    expect((await w.send(plain, {})).body.status).toBe("sent");
  });

  it("counts them in the guard against sending twice, by what is in them", async () => {
    const mail = server();
    const w = await writer(mail);
    const [one, two, three] = [await w.letter(), await w.letter(), await w.letter()];
    const bytes = randomBytes(12);
    const corrected = Uint8Array.from(bytes, (v, i) => (i === 3 ? v ^ 1 : v));
    await w.p.whole(one, bytes);
    await w.p.whole(two, bytes);
    await w.p.whole(three, corrected);
    expect((await w.send(one, { ifContentRevision: { files: await w.p.seen(one) } })).body.status).toBe("sent");
    expect(await w.send(two, { ifContentRevision: { files: await w.p.seen(two) } })).toMatchObject({ status: 409, body: { error: { code: "duplicate_send" } } });
    expect((await w.send(three, { ifContentRevision: { files: await w.p.seen(three) } })).body.status).toBe("sent");
    expect(mail.sent).toHaveLength(2);
  });

  it("holds the whole letter to what its mailbox takes", async () => {
    const w = await writer(server(), { smtpMaxSizeBytes: 200_000 });
    const draftId = await w.letter();
    await w.p.whole(draftId, randomBytes(80_000));
    expect((await w.send(draftId, { attachments: [inline(randomBytes(80_000))], ifContentRevision: { files: await w.p.seen(draftId) } })).status).toBe(413);
  });

  it("the right file with another checksum sends nothing", async () => {
    const mail = server();
    const w = await writer(mail);
    const draftId = await w.letter();
    await w.p.whole(draftId);
    const [file] = await w.p.seen(draftId);
    const wrong = [{ ...file!, contentSha256: sha(randomBytes(10)) }];
    expect(await w.send(draftId, { ifContentRevision: { files: wrong } })).toMatchObject({ status: 409, body: { error: { code: "draft_files_changed" } } });
    expect(mail.sent).toHaveLength(0);
    expect((await w.status(draftId)).status).toBe("draft");
    // The same for a letter scheduled for later.
    const sendAt = new Date(w.clock.now().getTime() + DAY).toISOString();
    expect(await w.p.call("POST", `/drafts/${draftId}/schedule`, { sendAt, ifContentRevision: { files: wrong } }))
      .toMatchObject({ status: 409, body: { error: { code: "draft_files_changed" } } });
    expect(mail.sent).toHaveLength(0);
    expect((await w.status(draftId)).status).toBe("draft");
  });
});

describe("the files stay until the letter is really gone", () => {
  it("a file the store cannot hand over sends nothing, says so and keeps the rest", async () => {
    const mail = server();
    const w = await writer(mail);
    const draftId = await w.letter();
    await w.p.whole(draftId);
    const lost = await w.p.whole(draftId);
    const refs = await w.p.seen(draftId);
    const path = [...w.held.keys()].find((k) => k.includes(lost))!;
    const bytes = w.held.get(path)!;
    w.held.delete(path);
    expect(await w.send(draftId, { ifContentRevision: { files: refs } })).toMatchObject({ status: 503, body: { error: { message: expect.stringContaining("could not be read") } } });
    expect((await w.status(draftId)).status).toBe("draft");
    expect(mail.sent).toHaveLength(0);
    // Gone for good, or not what was stored: no second press helps, so it says what does.
    w.missing(404);
    const attachAgain = { status: 409, body: { error: { message: expect.stringContaining("Attach it again") } } };
    expect(await w.send(draftId, { ifContentRevision: { files: refs } })).toMatchObject(attachAgain);
    w.held.set(path, Uint8Array.from(bytes, (v, i) => (i === 20 ? v ^ 1 : v)));
    expect(await w.send(draftId, { ifContentRevision: { files: refs } })).toMatchObject(attachAgain);
    expect((await w.status(draftId)).status).toBe("draft");
    w.held.set(path, bytes);
    expect((await w.send(draftId, { ifContentRevision: { files: refs } })).body.status).toBe("sent");
  });

  it.each(["the person", "the Sent folder", "a second press"])("an unconfirmed send keeps them until %s settles it", async (who) => {
    const mail = server({ fails: () => new Error("the line broke after the last byte"), inSent: () => arrived });
    let arrived = false;
    const w = await writer(mail);
    const draftId = await w.letter();
    const id = await w.p.whole(draftId);
    const refs = await w.p.seen(draftId);
    const key = randomUUID();
    await w.send(draftId, { ifContentRevision: { files: refs } }, key);
    w.clock.advance(DAY / 96);
    await w.send(draftId, { ifContentRevision: { files: refs } }, key);
    expect((await w.status(draftId)).status).toBe("unverified");
    expect((await w.row(id)).dekEnc).not.toBeNull();
    if (who === "the person") {
      expect((await w.p.call("POST", `/drafts/${draftId}/resolve`, { outcome: "arrived" })).status).toBe(200);
    } else if (who === "the Sent folder") {
      arrived = true;
      const found = await runSendReconcilePass(bindDb(w.db as never, { account: null }), { openSendAdapter: mail.open, now: () => w.clock.now() });
      expect(found.recheckedSent).toBe(1);
    } else {
      arrived = true;
      await w.send(draftId, { again: true, ifContentRevision: { files: refs } });
    }
    expect((await w.status(draftId)).status).toBe("sent");
    expect(await w.row(id)).toMatchObject({ dekEnc: null, filename: "" });
  });
});

describe("Send later with the draft's files as the press saw them", () => {
  it("copies them at the press, keeps the draft's own for a letter taken back, and lets them go when it leaves", async () => {
    const mail = server();
    const w = await writer(mail);
    const draftId = await w.letter();
    const [a, b] = [randomBytes(DRAFT_FILE_PIECE_BYTES + 3), randomBytes(9)];
    const id = randomUUID();
    await w.p.announce(draftId, id, a, "big.pdf");
    for (const n of [0, 1]) await w.p.piece(draftId, id, a, n);
    const sendAt = new Date(w.clock.now().getTime() + DAY).toISOString();
    const refs = await w.p.seen(draftId);
    expect((await w.p.call("POST", `/drafts/${draftId}/schedule`, { sendAt, ifContentRevision: { files: [] } })).body.error.code).toBe("draft_files_changed");
    expect((await w.p.call("POST", `/drafts/${draftId}/schedule-with-files`, { sendAt, attachments: [inline(b)], ifContentRevision: { files: [] } })).body.error.code).toBe("draft_files_changed");
    const schedule = () => w.p.call("POST", `/drafts/${draftId}/schedule-with-files`, { sendAt, attachments: [inline(b)], ifContentRevision: { files: refs } });
    expect(await schedule()).toMatchObject({ status: 200, body: { status: "scheduled", sendFiles: 2, files: [{ id }] } });
    expect((await w.p.call("DELETE", `/drafts/${draftId}/schedule`)).body).toMatchObject({ status: "draft", files: [{ id, ready: true }] });
    expect(await w.db.select().from(scheduledSendFiles)).toEqual([]);

    await schedule();
    // The appointment holds its own copy: the store may lose the draft's.
    w.held.clear();
    await runScheduledSendPass(bindDb(w.db as never, { account: null }), {
      openSendAdapter: mail.open, now: () => new Date(Date.parse(sendAt) + 60_000),
      files: { open: w.openScheduled, tidy: true },
    });
    expect(carried(mail.sent[0])).toEqual([["here.txt", hex(b)], ["big.pdf", hex(a)]]);
    expect(await w.row(id)).toMatchObject({ dekEnc: null, filename: "" });
  });
});
