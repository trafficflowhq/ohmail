import type { EngineMutation } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { HttpAdapter, MutationRejectedError } from "../src/index.js";

/**
 * ═══ A PRESS NAMES THE FILES THE SERVER HOLDS FOR ITS DRAFT ═══════════════════════════════════
 *
 * The server can keep the files of a draft. A press that saw them names ALL of them, in the
 * letter's order, in `ifContentRevision` as `{ revision?, files }` — an empty list included — and
 * the server refuses the press when the files it holds are not the ones named (`draft_files_changed`,
 * `draft_files_unseen`) instead of sending without them. The capability is asked of `/hello` before
 * anything is written, on every attempt. A press WITHOUT the field leaves byte for byte as it did
 * before: the plain version string, and no ask.
 */

const REV = "a".repeat(64);
const AT = "2026-09-09T09:00:00.000Z";

/** The draft's files as one press saw them: a whole file by id and checksum. */
const SEEN = [{ id: "f1", contentSha256: "ab".repeat(32) }];
/** A small file of the request itself — base64 "hello". */
const SMALL = { filename: "note.txt", contentType: "text/plain", contentBase64: "aGVsbG8=" };

interface Call { method: string; path: string; body: Record<string, unknown> }

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", "x-sync-seq": "7" },
});

/**
 * A server that answers every route this press touches. `over` bends one answer: the features
 * `/hello` states, a `/hello` that does not answer, the version the row PUT echoes, what the send
 * and the schedule answer, a send whose first answer is lost, and the schedule-files door.
 */
function server(over: {
  features?: Record<string, unknown>;
  helloStatus?: number;
  putRevision?: string | null;
  send?: Response;
  sendLost?: boolean;
  schedule?: Response;
  scheduleFilesCheck?: boolean;
  /** What the question after an earlier press under this key answers; `no` where a test does not care. */
  attempt?: () => Response;
  /** The draft as a read of its row answers it. */
  row?: Record<string, unknown>;
} = {}) {
  const calls: Call[] = [];
  let sends = 0;
  const adapter = new HttpAdapter({
    baseUrl: "http://wire.test",
    getCookie: () => null,
    ...(over.scheduleFilesCheck === true ? { scheduleFilesCheck: true } : {}),
    fetch: async (url, init) => {
      const call: Call = {
        method: init?.method ?? "GET",
        path: new URL(url, "http://wire.test").pathname,
        body: typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {},
      };
      calls.push(call);
      if (call.path === "/hello") {
        return over.helloStatus === undefined
          ? json({ product: "ohmail", features: over.features ?? { draftFiles: true, scheduleFiles: true } })
          : json({ error: { code: "boom" } }, over.helloStatus);
      }
      if (call.path.endsWith("/send-attempt")) return over.attempt?.() ?? json({ found: false });
      if (call.path === "/drafts/d1" && call.method === "GET" && over.row) return json(over.row);
      if (call.path === "/drafts/d1" && call.method === "PUT") {
        const revision = over.putRevision === undefined ? REV : over.putRevision;
        return json({ id: "d1", bcc: [], mailboxId: "mbx-1", ...(revision ? { contentRevision: revision } : {}) });
      }
      if (call.path.endsWith("/send")) {
        sends += 1;
        if (over.sendLost === true && sends === 1) throw new Error("the answer was lost");
        return over.send ?? json({ status: "sent", providerMessageId: "<id@x>" });
      }
      if (call.path.endsWith("/schedule") || call.path.endsWith("/schedule-with-files")) {
        return over.schedule ?? json({ id: "d1", updatedAt: "2026-09-08T09:00:00.000Z" });
      }
      return json({});
    },
  });
  return { adapter, calls };
}

/** One press of the row `d1`, with the pieces a test bends. */
const press = (over: {
  attachments?: typeof SMALL[];
  draftFiles?: { id: string; contentSha256: string }[];
  sendAt?: string;
} = {}): EngineMutation => ({
  kind: "mail_send",
  inReplyTo: null,
  draftId: "d1",
  subject: "the invoice",
  body: "Here is the invoice you asked for.",
  to: [{ name: null, address: "chosen@example.com" }],
  ...over,
} as EngineMutation);

const bodyOf = (calls: Call[], suffix: string): Record<string, unknown> =>
  calls.find((c) => c.path.endsWith(suffix))?.body ?? {};
const helloCount = (calls: Call[]): number => calls.filter((c) => c.path === "/hello").length;

describe("a press names the files the server holds for its draft", () => {
  it("checks an interrupted Send without sending and waits for a definite answer", async () => {
    const row = { status: "draft", contentRevision: REV };
    const taken = server({ row, attempt: () => json({ found: true }) });
    const missing = server({ row, attempt: () => json({ found: false }) });
    const offline = server({ row, attempt: () => json({}, 503) });
    const unsupported = server({ row, attempt: () => json({}, 404) });
    expect(await taken.adapter.draftStands("d1", "pressed")).toMatchObject({ attempted: true });
    expect(await missing.adapter.draftStands("d1", "pressed")).toMatchObject({ attempted: false });
    expect(missing.calls.map((c) => c.path).slice(-2)).toEqual(["/drafts/d1/send-attempt", "/drafts/d1"]);
    expect(await offline.adapter.draftStands("d1", "pressed")).toBeUndefined();
    expect(await unsupported.adapter.draftStands("d1", "pressed")).toBeUndefined();
    for (const probe of [taken, missing, offline, unsupported])
      expect(probe.calls.map((call) => call.method)).toEqual(["GET", "GET"]);
  });

  it.each([["no files yet", []], ["one file already", SEEN]])(
    "a planned letter names the file that only this device has, with %s on the server",
    async (_what, draftFiles) => {
      const planned = server({ scheduleFilesCheck: true });
      await planned.adapter.mutate(press({ draftFiles, attachments: [SMALL], sendAt: AT }), { idempotencyKey: "k-named" });
      expect(planned.calls.find((c) => c.method === "PUT")?.body.attachmentNames).toEqual([SMALL.filename]);
      const alike = server({ scheduleFilesCheck: true });
      const attachmentNames = [SMALL.filename, SMALL.filename];
      await alike.adapter.mutate(
        { ...press({ draftFiles, attachments: [SMALL], sendAt: AT }), attachmentNames } as EngineMutation, { idempotencyKey: "k-alike" });
      expect(alike.calls.find((c) => c.method === "PUT")?.body.attachmentNames).toEqual(attachmentNames);
      const now = server();
      await now.adapter.mutate(press({ draftFiles, attachments: [SMALL] }), { idempotencyKey: "k-now" });
      expect(now.calls.find((c) => c.method === "PUT")?.body).not.toHaveProperty("attachmentNames");
    },
  );

  it("a press without the field leaves as it always did", async () => {
    // A send, plain: the version rides as the plain string it has always been, and no ask is made.
    const plain = server();
    await plain.adapter.mutate(press(), { idempotencyKey: "k-plain" });
    expect(bodyOf(plain.calls, "/send").ifContentRevision).toBe(REV);
    expect(helloCount(plain.calls)).toBe(0);

    // A send with a file of its own: the bytes ride, and the version is still the plain string.
    const own = server();
    await own.adapter.mutate(press({ attachments: [SMALL] }), { idempotencyKey: "k-own" });
    expect(bodyOf(own.calls, "/send").attachments).toEqual([SMALL]);
    expect(bodyOf(own.calls, "/send").ifContentRevision).toBe(REV);
    expect(helloCount(own.calls)).toBe(0);

    // An appointment without files: the plain string, and no ask.
    const later = server();
    await later.adapter.mutate(press({ sendAt: AT }), { idempotencyKey: "k-later" });
    expect(bodyOf(later.calls, "/schedule").ifContentRevision).toBe(REV);
    expect(helloCount(later.calls)).toBe(0);

    // An appointment WITH a file of its own: the one ask this kind of schedule has always made
    // (the schedule-files door) and no second one; the version is still the plain string.
    const door = server({ scheduleFilesCheck: true });
    await door.adapter.mutate(press({ sendAt: AT, attachments: [SMALL] }), { idempotencyKey: "k-door" });
    expect(bodyOf(door.calls, "/schedule-with-files").ifContentRevision).toBe(REV);
    expect(helloCount(door.calls)).toBe(1);
  });

  it("a press names the files it saw, an empty list too, beside its own version", async () => {
    const empty = server();
    await empty.adapter.mutate(press({ draftFiles: [] }), { idempotencyKey: "k-empty" });
    expect(bodyOf(empty.calls, "/send").ifContentRevision).toEqual({ revision: REV, files: [] });

    const named = server();
    await named.adapter.mutate(press({ draftFiles: SEEN }), { idempotencyKey: "k-named" });
    expect(bodyOf(named.calls, "/send").ifContentRevision).toEqual({ revision: REV, files: SEEN });

    // A server that never named a version: the object rides, without a revision.
    const blind = server({ putRevision: null });
    await blind.adapter.mutate(press({ draftFiles: SEEN }), { idempotencyKey: "k-blind" });
    expect(bodyOf(blind.calls, "/send").ifContentRevision).toEqual({ files: SEEN });
  });

  it("a small file of the request rides beside the files on the server", async () => {
    const both = server();
    await both.adapter.mutate(press({ attachments: [SMALL], draftFiles: SEEN }), { idempotencyKey: "k-both" });
    const body = bodyOf(both.calls, "/send");
    expect(body.attachments).toEqual([SMALL]);
    expect(body.ifContentRevision).toEqual({ revision: REV, files: SEEN });
  });

  it("Send later with files on the server only goes to the door for files and carries no bytes", async () => {
    const held = server({ scheduleFilesCheck: true });
    await held.adapter.mutate(press({ sendAt: AT, draftFiles: SEEN }), { idempotencyKey: "k-held" });
    const later = held.calls.find((c) => c.path.endsWith("/schedule-with-files"));
    expect(later, "the appointment did not go to the door for files").toBeDefined();
    expect(later?.body.sendAt).toBe(AT);
    expect(later?.body.ifContentRevision).toEqual({ revision: REV, files: SEEN });
    expect(later?.body.attachments).toBeUndefined();
    expect(later?.body.stagedAttachmentIds).toBeUndefined();
    expect(held.calls.some((c) => c.path.endsWith("/schedule")), "the plain schedule was used").toBe(false);
  });

  it("a server that lost the capability gets no request that writes, and one that does not answer is asked again later", async () => {
    const lost = server({ features: {} });
    const refused = await lost.adapter.mutate(press({ draftFiles: SEEN }), { idempotencyKey: "k-lost" })
      .then(() => null, (e: unknown) => e as MutationRejectedError);
    expect(refused).toBeInstanceOf(MutationRejectedError);
    expect(refused?.code).toBe("draft_files_unavailable");
    expect(refused?.retryable).toBe(false);
    expect(refused?.message).toBe("Your server no longer keeps the files of drafts, so this message was not sent. Attach them again.");
    // The ask stands before anything is written: what left are two questions, the second whether this press went before.
    expect(lost.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /hello", "GET /drafts/d1/send-attempt"]);

    const mute = server({ helloStatus: 500 });
    const noAnswer = await mute.adapter.mutate(press({ draftFiles: SEEN }), { idempotencyKey: "k-mute" })
      .then(() => null, (e: unknown) => e as MutationRejectedError);
    expect(noAnswer?.code).toBe("network");
    expect(noAnswer?.retryable).toBe(true);
    expect(noAnswer?.message).toBe("ohmail could not ask your server whether it still keeps this message's files");
    expect(mute.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /hello"]);
  });

  it("draft_files_changed ends the press, names the row and is not retried", async () => {
    const moved = server({
      send: json({ error: { code: "draft_files_changed", message: "The files of this message changed on another device." } }, 409),
    });
    const ended = await moved.adapter.mutate(press({ draftFiles: SEEN }), { idempotencyKey: "k-moved" })
      .then(() => null, (e: unknown) => e as MutationRejectedError);
    expect(ended).toBeInstanceOf(MutationRejectedError);
    expect(ended?.code).toBe("draft_files_changed");
    expect(ended?.retryable).toBe(false);
    expect(ended?.entityId).toBe("d1");

    // The schedule answers it the same way, with the other of the two codes.
    const scheduled = server({
      scheduleFilesCheck: true,
      schedule: json({ error: { code: "draft_files_unseen", message: "This message has a file that this version of ohmail does not show." } }, 409),
    });
    const stopped = await scheduled.adapter.mutate(press({ sendAt: AT, draftFiles: SEEN }), { idempotencyKey: "k-stopped" })
      .then(() => null, (e: unknown) => e as MutationRejectedError);
    expect(stopped?.code).toBe("draft_files_unseen");
    expect(stopped?.retryable).toBe(false);
    expect(stopped?.entityId).toBe("d1");
  });

  it("a repeat uses the pressed list", async () => {
    const lostAnswer = server({ sendLost: true });
    const m = press({ draftFiles: SEEN });
    const first = await lostAnswer.adapter.mutate(m, { idempotencyKey: "k-repeat" }).then(() => "answered", () => "lost");
    expect(first, "the first attempt's answer was the one lost").toBe("lost");
    await lostAnswer.adapter.mutate(m, { idempotencyKey: "k-repeat" });
    const sends = lostAnswer.calls.filter((c) => c.path.endsWith("/send"));
    expect(sends).toHaveLength(2);
    expect(sends[0]?.body.ifContentRevision).toEqual({ revision: REV, files: SEEN });
    expect(sends[1]?.body.ifContentRevision).toEqual({ revision: REV, files: SEEN });
    // The row was written once; the repeat went under the same key and named the same files.
    expect(lostAnswer.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
  });
});

describe("a press that may have gone, or that belongs to no draft", () => {
  const writes = (calls: Call[]): string[] => calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`);

  it("a repeat after a lost answer, to a server that lost the switch since, is answered from its reservation", async () => {
    const over: Parameters<typeof server>[0] = { sendLost: true, attempt: () => json({ found: true }) };
    const s = server(over);
    const opts = { idempotencyKey: "k-went" };
    await expect(s.adapter.mutate(press({ draftFiles: SEEN }), opts)).rejects.toMatchObject({ retryable: true });
    over.features = {};
    await expect(s.adapter.mutate(press({ draftFiles: SEEN }), opts)).resolves.toMatchObject({ providerMessageId: "<id@x>" });
  });

  it("and where the server does not say whether it went, nothing is claimed", async () => {
    const s = server({ features: {}, attempt: () => json({ error: { code: "boom" } }, 500) });
    await expect(s.adapter.mutate(press({ draftFiles: SEEN }), { idempotencyKey: "k-unsure" })).rejects.toMatchObject({ code: "network", retryable: true });
    expect(writes(s.calls)).toEqual([]);
  });

  it("files of one draft never ride a press that names another row, or none: nothing is written", async () => {
    const other = server();
    await expect(other.adapter.mutate(press({ draftFiles: SEEN }), {
      idempotencyKey: "k-other", createdRow: { id: "d2", revision: null, fingerprint: "x" },
    } as never)).rejects.toMatchObject({ code: "draft_files_unbound", retryable: false });
    const none = server();
    await expect(none.adapter.mutate({ ...press({ draftFiles: SEEN }), draftId: undefined } as EngineMutation, { idempotencyKey: "k-none" }))
      .rejects.toMatchObject({ code: "draft_files_unbound" });
    expect([writes(other.calls), writes(none.calls)]).toEqual([[], []]);
  });

  it("an appointment with the same time and as many files is not taken for this one", async () => {
    const s = server({
      scheduleFilesCheck: true, attempt: () => json({ error: { code: "not_found" } }, 404),
      row: { id: "d1", status: "scheduled", sendAt: AT, sendFiles: 1 },
    });
    await expect(s.adapter.mutate(press({ sendAt: AT, draftFiles: SEEN }), {
      idempotencyKey: "k-appointed", schedulePress: { id: "press-1", replay: true, asked: true },
    } as never)).rejects.toMatchObject({ code: "schedule_unconfirmed", retryable: false });
    // Ended before it asked: it goes on as the first press it is, and never settles on another one's appointment.
    const early = server({
      scheduleFilesCheck: true, attempt: () => json({ error: { code: "not_found" } }, 404),
      row: { id: "d1", status: "scheduled", sendAt: AT, sendFiles: 1 },
      schedule: json({ error: { code: "draft_files_changed", message: "changed" } }, 409),
    });
    const opts = { idempotencyKey: "k-early", schedulePress: { id: "press-2", replay: true, asked: false } } as never;
    await expect(early.adapter.mutate(press({ sendAt: AT, draftFiles: SEEN }), opts)).rejects.toMatchObject({ code: "draft_files_changed" });
  });
});
