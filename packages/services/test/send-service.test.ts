import { describe, it, expect } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import net from "node:net";
import { Duplex } from "node:stream";
import { and, eq, sql } from "drizzle-orm";
import { makeTestDb } from "@trafficflow/db/testing";
import { mailboxes, drafts, outboundSends, outboundSentCopies, messages, threads, bindDb } from "@trafficflow/db";
import type { OpenSendAdapter, OutboundMessage } from "@trafficflow/core";
import { createLogger, normalizeMime, SendNotSubmitted, SentCopyAppendFailed, UNMETERED_STORAGE_CAP, type SendOptions, type StorageCap } from "@trafficflow/core";
import { ImapAdapter, outboundToMail } from "@trafficflow/core/adapters/imap";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import {
  SendService, SEND_COPY_OWED_MAX_ATTEMPTS, SEND_COPY_OWED_WAITS_MS, SEND_STALE_AFTER_MS, SEND_UPLOAD_DROPPED_SENTENCE,
  OWED_COPY_CLOUD, OWED_COPY_SELF_HOST, SEND_COPY_OWED_DEFER_MS, SEND_COPY_OWED_HOLD_MS, SEND_COPY_OWED_SETTLE_MS,
  SEND_COPY_OWED_STAGED_NOT_DUE, SEND_COPY_OWED_CLAIM_MS, SENT_COPY_PASS_WINDOW, dbFor, runOwedSentCopyPass, sentCopyRefusalOf,
} from "../src/index.js";
import type { ServiceContext, StagedAttachmentSource } from "../src/index.js";
import { serializeDraftBody } from "../src/outbound-html.js";
import { ServiceError } from "../src/errors.js";
import { SENT_COPY_MAILBOX_WAITS_MS, SENT_COPY_TURN_MAX, SENT_COPY_TURN_UNIT } from "../src/sent-copy-pass.js";
import { owedCopiesDueNow, ownAttempts, SEND_COPY_OWED_MAILBOX_UNIT } from "../src/send-service.js";

const svc = new SendService();
const NOW = new Date("2026-07-28T12:00:00Z");

/**
 * A fake SendAdapter factory + a spy state so the double-send tests can COUNT
 * `send` calls and DRIVE `messageInSent` — no network (the crux of Phase 3c). It
 * echoes the pre-minted `messageId` back as the providerMessageId, exactly as the
 * real ImapAdapter does.
 */
function fakeAdapter(opts: { inSent?: boolean; throwOnSend?: boolean; throwAppendFailed?: boolean } = {}) {
  const state = { sendCalls: 0, closes: 0, sentIds: [] as string[], probed: [] as string[], sent: [] as OutboundMessage[] };
  const factory: OpenSendAdapter = async () => ({
    async send(msg: OutboundMessage) {
      state.sendCalls += 1;
      state.sentIds.push(msg.messageId!);
      state.sent.push(msg);
      if (opts.throwOnSend) throw new Error("smtp boom");
      // The real adapter's shape for "SMTP took it, the Sent APPEND did not" — the delivered id rides the error.
      if (opts.throwAppendFailed) throw new SentCopyAppendFailed(msg.messageId!, new Error("append boom"));
      return { providerMessageId: msg.messageId! };
    },
    async messageInSent(id: string) {
      state.probed.push(id);
      return opts.inSent ?? false;
    },
    async close() {
      state.closes += 1;
    },
  });
  return { factory, state };
}

async function setup() {
  const db = await makeTestDb();
  const A = randomUUID();
  const B = randomUUID();
  const [mb] = await db.insert(mailboxes).values({ accountId: A, provider: "imap", address: "mila@lichtgrat.example" }).returning();
  const ctx: ServiceContext = { db: dbFor(db, A), accountId: A, userId: null, now: () => NOW, requestId: "r" };
  const ctxB: ServiceContext = { db: dbFor(db, B), accountId: B, userId: null, now: () => NOW, requestId: "r" };
  async function newDraft(status = "draft", over: { subject?: string; body?: string; html?: string } = {}) {
    const [d] = await db.insert(drafts).values({
      accountId: A, mailboxId: mb!.id, subject: "Re: hi", body: "Thanks!",
      to: [{ name: null, address: "you@example.com" }], status,
      ...over,
    }).returning();
    return d!.id;
  }
  return { db, A, B, mailboxId: mb!.id, ctx, ctxB, newDraft };
}

describe("SendService — gated idempotent send (Phase 3c)", () => {
  it("first send: SMTP once, draft → sent, outbound_sends → sent, providerMessageId captured", async () => {
    const { db, ctx, newDraft } = await setup();
    const draftId = await newDraft();
    const { factory, state } = fakeAdapter();

    const res = await svc.send(ctx, draftId, "k1", { openSendAdapter: factory });

    expect(res.status).toBe("sent");
    expect(state.sendCalls).toBe(1);
    expect(res.providerMessageId).toBe(state.sentIds[0]);      // the pre-minted id, echoed back
    expect(res.providerMessageId).toMatch(/^<.+@lichtgrat\.example>$/);  // minted from the mailbox domain
    expect(res.seq).toBeGreaterThan(0);
    expect(state.closes).toBe(1);                               // adapter always closed

    const [d] = await db.select().from(drafts).where(eq(drafts.id, draftId));
    expect(d!.status).toBe("sent");
    const [row] = await db.select().from(outboundSends).where(eq(outboundSends.draftId, draftId));
    expect(row!.status).toBe("sent");
    expect(row!.providerMessageId).toBe(res.providerMessageId);
    expect(row!.mintedMessageId).toBe(res.providerMessageId);   // minted up front == delivered id
    expect(row!.sentAt).toBeInstanceOf(Date);
  });

  it.each([
    { format: "legacy code", text: "one\n  two", html: "<pre><code>one\n  two</code></pre>" },
    { format: "ordinary rich text", text: "ordinary", html: "<p><strong>ordinary</strong></p>" },
    { format: "plain lines", text: "one\ntwo\nthree", html: undefined },
  ])("sends previously stored $format byte for byte", async ({ text, html }) => {
    const { ctx, newDraft } = await setup();
    const draftId = await newDraft("draft", { body: text, ...(html ? { html } : {}) });
    const { factory, state } = fakeAdapter();
    await svc.send(ctx, draftId, "unchanged-body", { openSendAdapter: factory });
    const sent = state.sent[0]!;
    const baseline = { ...sent, text, html };
    const actual = await normalizeMime(await composed(sent));
    const before = await normalizeMime(await composed(baseline));
    expect(actual.textBody).toBe(before.textBody);
    expect(actual.htmlBody).toBe(before.htmlBody);
    expect(sent.text).toBe(text);
    expect(sent.html).toBe(html);
  });

  it("sends the saved formatting of a new draft byte for byte", async () => {
    const { ctx, newDraft } = await setup();
    const { html, text } = serializeDraftBody("<p>Materials</p><ul><li>Chalk</li></ul>");
    const draftId = await newDraft("draft", { body: text, html });
    const { factory, state } = fakeAdapter();
    await svc.send(ctx, draftId, "saved-formatting", { openSendAdapter: factory });
    expect(html).toBe('<p style="margin:0">Materials</p><ul style="margin-top:0;margin-bottom:0"><li>Chalk</li></ul>');
    expect(state.sent[0]!.html).toBe(html);
    expect(state.sent[0]!.text).toBe(text);
  });

  it("delivers the source edges of an authored code block verbatim with indentation", async () => {
    const { ctx, newDraft } = await setup();
    const draft = serializeDraftBody('<pre data-ohmail-code="1"><code>\r\none  \r\n\r\n  two  \r\n\r\n</code></pre>');
    const draftId = await newDraft("draft", { html: draft.html, body: draft.text });
    const { factory, state } = fakeAdapter();
    await svc.send(ctx, draftId, "code-source", { openSendAdapter: factory });
    const delivered = await normalizeMime(await composed(state.sent[0]!));
    expect(delivered.textBody?.replace(/\r\n/g, "\n")).toBe("\n    one  \n\n      two  \n\n");
    expect(delivered.htmlBody?.replace(/\r\n/g, "\n")).toContain("<code>\none  \n\n  two  \n\n</code>");
    expect(delivered.htmlBody).not.toContain("data-ohmail-code");
  });

  it("sends a divider-only draft as a rule and a plain divider line", async () => {
    const { ctx, newDraft } = await setup();
    const draft = serializeDraftBody("<hr><p></p>");
    const draftId = await newDraft("draft", { html: draft.html, body: draft.text });
    const { factory, state } = fakeAdapter();
    expect((await svc.send(ctx, draftId, "divider-only", { openSendAdapter: factory })).status).toBe("sent");
    const delivered = await normalizeMime(await composed(state.sent[0]!));
    expect(delivered.htmlBody).toContain('<hr style="border:0;');
    expect(delivered.textBody).toBe("--------");
  });

  it("delivers heading sizes, a divider and a code block in both MIME parts", async () => {
    const { ctx, newDraft } = await setup();
    const draft = serializeDraftBody(
      '<h1>Release</h1><h2>Install</h2><h3>Notes</h3><hr><pre data-ohmail-code="1"><code>one\n  two</code></pre>',
    );
    const draftId = await newDraft("draft", { html: draft.html, body: draft.text });
    const { factory, state } = fakeAdapter();

    expect((await svc.send(ctx, draftId, "formats", { openSendAdapter: factory })).status).toBe("sent");
    const delivered = await normalizeMime(await composed(state.sent[0]!));
    const html = delivered.htmlBody?.replace(/\r\n/g, "\n");
    expect(html).toMatch(/<h1 style="font-size:28px;[^"]*">Release<\/h1>/);
    expect(html).toMatch(/<h2 style="font-size:20px;[^"]*">Install<\/h2>/);
    expect(html).toMatch(/<h3 style="font-size:17px;[^"]*">Notes<\/h3>/);
    expect(html).toContain('<hr style="border:0;');
    expect(html).toContain("white-space:pre-wrap");
    expect(html).toContain("<code>one\n  two</code>");
    expect(delivered.textBody?.replace(/\r\n/g, "\n")).toBe("Release\nInstall\nNotes\n--------\n    one\n      two");
  });

  it("threads Cc AND Bcc from the draft into the OutboundMessage the adapter is handed", async () => {
    // The service is where the stored recipients become the envelope. The header/envelope
    // asymmetry that makes Bcc blind is one layer down (the MIME builder,
    // `packages/core/test/outbound-cc-bcc.test.ts`); what this proves is that the service does not
    // DROP the bcc on the way there — the bug this slice replaced, where `drafts.cc` was stored and
    // never delivered.
    const { db, ctx, A, mailboxId } = await setup();
    const [d] = await db.insert(drafts).values({
      accountId: A, mailboxId, subject: "numbers", body: "see attached",
      to: [{ name: null, address: "to@example.com" }],
      cc: [{ name: "Cee", address: "cc@example.com" }],
      bcc: [{ name: null, address: "bcc@example.com" }],
      status: "draft",
    }).returning();
    const { factory, state } = fakeAdapter();

    const res = await svc.send(ctx, d!.id, "cc-bcc-1", { openSendAdapter: factory });

    expect(res.status).toBe("sent");
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]!.to).toEqual(["to@example.com"]);
    // A name rides with its address (the header shows it); the envelope is the address alone.
    expect(state.sent[0]!.cc).toEqual([{ name: "Cee", address: "cc@example.com" }]);
    expect(state.sent[0]!.bcc).toEqual(["bcc@example.com"]);
  });

  it("a draft with recipients ONLY in Bcc is still a real send, not 'no recipients'", async () => {
    // The "no recipients" refusal is about an empty envelope, not an empty To — a mailing-list
    // style blind send addresses everyone in Bcc.
    const { db, ctx, A, mailboxId } = await setup();
    const [d] = await db.insert(drafts).values({
      accountId: A, mailboxId, subject: "quiet word", body: "hi",
      to: [], cc: [], bcc: [{ name: null, address: "blind@example.com" }], status: "draft",
    }).returning();
    const { factory, state } = fakeAdapter();

    const res = await svc.send(ctx, d!.id, "bcc-only", { openSendAdapter: factory });

    expect(res.status).toBe("sent");
    expect(state.sent[0]!.to).toEqual([]);
    expect(state.sent[0]!.bcc).toEqual(["blind@example.com"]);
  });

  it("CRUX — same Idempotency-Key does NOT resend: send twice → send-count 1, same result", async () => {
    const { ctx, newDraft } = await setup();
    const draftId = await newDraft();
    const { factory, state } = fakeAdapter();

    const first = await svc.send(ctx, draftId, "same", { openSendAdapter: factory });
    const second = await svc.send(ctx, draftId, "same", { openSendAdapter: factory });

    expect(state.sendCalls).toBe(1);                            // NEVER a second send
    expect(second.status).toBe("sent");
    expect(second.providerMessageId).toBe(first.providerMessageId);
  });

  it("CRUX — crash-recovery, DELIVERED: a stale pending whose id IS in Sent reconciles to sent, NO resend", async () => {
    const { db, ctx, mailboxId, A } = await setup();
    // A crashed prior attempt: draft left 'sending', a pending outbound_sends row
    // whose minted id IS present in the Sent folder (fake messageInSent → true).
    const [d] = await db.insert(drafts).values({
      accountId: A, mailboxId, subject: "s", body: "b",
      to: [{ name: null, address: "you@example.com" }], status: "sending",
    }).returning();
    const minted = "<delivered-9f3c@lichtgrat.example>";
    await db.insert(outboundSends).values({
      accountId: A, idempotencyKey: "recover", draftId: d!.id, mintedMessageId: minted, status: "pending",
      // STALE, explicitly: older than `SEND_STALE_AFTER_MS`, so no invocation can still be behind
      // it. A YOUNG pending row is a send in flight and must answer `in_flight` instead of being
      // probed — see the dedicated case below.
      createdAt: new Date(NOW.getTime() - SEND_STALE_AFTER_MS - 1000),
    });
    const { factory, state } = fakeAdapter({ inSent: true });

    const res = await svc.send(ctx, d!.id, "recover", { openSendAdapter: factory });

    expect(res.status).toBe("sent");
    expect(state.sendCalls).toBe(0);                            // reconciled, NOT resent
    expect(state.probed).toContain(minted);                    // verified by Sent
    expect(res.providerMessageId).toBe(minted);
    const [row] = await db.select().from(outboundSends).where(eq(outboundSends.id, (await db.select().from(outboundSends).where(eq(outboundSends.draftId, d!.id)))[0]!.id));
    expect(row!.status).toBe("sent");
    const [draft] = await db.select().from(drafts).where(eq(drafts.id, d!.id));
    expect(draft!.status).toBe("sent");
  });

  it("CRUX — crash-recovery, AMBIGUOUS: a stale pending NOT in Sent → unverified, NO resend", async () => {
    const { db, ctx, mailboxId, A } = await setup();
    const [d] = await db.insert(drafts).values({
      accountId: A, mailboxId, subject: "s", body: "b",
      to: [{ name: null, address: "you@example.com" }], status: "sending",
    }).returning();
    const minted = "<ambiguous-2b1a@lichtgrat.example>";
    await db.insert(outboundSends).values({
      accountId: A, idempotencyKey: "amb", draftId: d!.id, mintedMessageId: minted, status: "pending",
      createdAt: new Date(NOW.getTime() - SEND_STALE_AFTER_MS - 1000),     // stale: no live sender
    });
    const { factory, state } = fakeAdapter({ inSent: false });

    const res = await svc.send(ctx, d!.id, "amb", { openSendAdapter: factory });

    expect(res.status).toBe("unverified");
    expect(state.sendCalls).toBe(0);                            // NEVER auto-resend on ambiguity
    const [row] = await db.select().from(outboundSends).where(eq(outboundSends.draftId, d!.id));
    expect(row!.status).toBe("unverified");
    const [draft] = await db.select().from(drafts).where(eq(drafts.id, d!.id));
    expect(draft!.status).toBe("unverified");
  });

  it("a YOUNG pending reservation is in_flight — the recovery path must not probe a live send", async () => {
    // The double-tap. The first attempt is still mid-SMTP; probing Sent now finds nothing (the
    // message has not landed YET) and writing `unverified` would report a SUCCEEDING send as
    // ambiguous and tell the user to go check their Sent folder. It also made the `in_flight`
    // outcome this service declares unreachable.
    const { db, ctx, mailboxId, A } = await setup();
    const [d] = await db.insert(drafts).values({
      accountId: A, mailboxId, subject: "s", body: "b",
      to: [{ name: null, address: "you@example.com" }], status: "sending",
    }).returning();
    await db.insert(outboundSends).values({
      accountId: A, idempotencyKey: "live", draftId: d!.id,
      mintedMessageId: "<inflight-1@lichtgrat.example>", status: "pending",
      createdAt: new Date(NOW.getTime() - 5_000),        // 5 s old: an invocation could still be alive
    });
    const { factory, state } = fakeAdapter({ inSent: false });

    const res = await svc.send(ctx, d!.id, "live", { openSendAdapter: factory });

    expect(res.status).toBe("in_flight");
    expect(state.sendCalls).toBe(0);                     // never resent
    expect(state.probed).toEqual([]);                    // and never even probed
    // The reservation is UNTOUCHED, so the real sender can still finalize it.
    const [row] = await db.select().from(outboundSends).where(eq(outboundSends.draftId, d!.id));
    expect(row!.status).toBe("pending");
    const [draftRow] = await db.select().from(drafts).where(eq(drafts.id, d!.id));
    expect(draftRow!.status).toBe("sending");
  });

  it("the cutoff is a boundary, not a vibe: one ms past it, recovery runs", async () => {
    const { db, ctx, mailboxId, A } = await setup();
    const [d] = await db.insert(drafts).values({
      accountId: A, mailboxId, subject: "s", body: "b",
      to: [{ name: null, address: "you@example.com" }], status: "sending",
    }).returning();
    await db.insert(outboundSends).values({
      accountId: A, idempotencyKey: "edge", draftId: d!.id,
      mintedMessageId: "<edge-1@lichtgrat.example>", status: "pending",
      createdAt: new Date(NOW.getTime() - SEND_STALE_AFTER_MS - 1),
    });
    const { factory } = fakeAdapter({ inSent: true });
    expect((await svc.send(ctx, d!.id, "edge", { openSendAdapter: factory })).status).toBe("sent");
  });

  /**
   * THIS CASE USED TO ASSERT THE DEFECT, AND THE EXPECTATION MOVED BY RULING.
   *
   * It read: two drafts from the same fixture, sent under `key-A` and `key-B`, expecting TWO
   * deliveries and two reservation rows. That is not an incidental fixture collision — it is
   * exactly the sequence a duplicate send takes, written down as a passing test: one message, two
   * drafts, two keys, two copies in somebody's inbox. The account now claims a message's CONTENT
   * for `SEND_DUPLICATE_WINDOW_MS`, so the second one is refused whatever key it carries and
   * whatever draft it names.
   *
   * The original intent is worth keeping and is kept: a FRESH KEY IS NOT BLOCKED BY THE KEY GATE.
   * That is now asserted where it is actually true — on a different message — and the case the old
   * one really covered is asserted beside it, so this file is stricter than it was rather than
   * looser. Splitting them is what makes each one able to fail alone.
   */
  it("a DIFFERENT key on a DIFFERENT message sends again (a second outbound_sends row)", async () => {
    const { db, ctx, newDraft } = await setup();
    const d1 = await newDraft();
    const d2 = await newDraft("draft", { body: "Thanks — one more thing." });
    const { factory, state } = fakeAdapter();

    await svc.send(ctx, d1, "key-A", { openSendAdapter: factory });
    await svc.send(ctx, d2, "key-B", { openSendAdapter: factory });

    expect(state.sendCalls).toBe(2);
    const rows = await db.select().from(outboundSends);
    expect(rows).toHaveLength(2);
  });

  it("a DIFFERENT key on the SAME message is refused — one submission, and the second reservation rolls back", async () => {
    const { db, ctx, newDraft } = await setup();
    const d1 = await newDraft();
    const d2 = await newDraft();                     // byte-identical: the measured duplicate shape
    const { factory, state } = fakeAdapter();

    await svc.send(ctx, d1, "key-A", { openSendAdapter: factory });
    const err = await svc.send(ctx, d2, "key-B", { openSendAdapter: factory })
      .catch((e: unknown) => e);

    expect(err).toMatchObject({ httpStatus: 409, code: "duplicate_send" });
    // The assertion is the SUBMISSION count, not the row count: the submission is the harm.
    expect(state.sendCalls).toBe(1);
    // And the refusal rolled its own reservation back rather than leaving a spent row behind.
    const rows = await db.select().from(outboundSends);
    expect(rows).toHaveLength(1);
    const [second] = await db.select().from(drafts).where(eq(drafts.id, d2));
    expect(second!.status, "the refused draft is untouched and still sendable").toBe("draft");
  });

  it("SMTP throws but the id IS in Sent → sent (verify-on-throw, no assumption)", async () => {
    const { ctx, newDraft } = await setup();
    const draftId = await newDraft();
    const { factory, state } = fakeAdapter({ throwOnSend: true, inSent: true });

    const res = await svc.send(ctx, draftId, "throw-ok", { openSendAdapter: factory });

    expect(res.status).toBe("sent");
    expect(state.sendCalls).toBe(1);                            // the single (throwing) attempt
    expect(state.probed.length).toBe(1);                       // then verified by Sent
  });

  it("SMTP throws and the id is NOT in Sent → unverified (never blindly failed/resent)", async () => {
    const { ctx, newDraft } = await setup();
    const draftId = await newDraft();
    const { factory, state } = fakeAdapter({ throwOnSend: true, inSent: false });

    const res = await svc.send(ctx, draftId, "throw-amb", { openSendAdapter: factory });

    expect(res.status).toBe("unverified");
    expect(state.sendCalls).toBe(1);
  });

  /**
   * THE SENT COPY FAILED, NOT THE SEND. `ImapAdapter.send` appends to Sent AFTER `sendMail`
   * resolved, and one `catch` over both used to read an append fault as "SMTP threw": probe, miss
   * (nothing was appended), `unverified` — a person sent to look for their own delivered mail.
   * Mutation: drop the `SentCopyAppendFailed` arm in `send()`'s catch → status reads `unverified`.
   */
  it("the Sent APPEND fails after SMTP accepted the message → sent, no probe, the copy's absence logged", async () => {
    const { ctx, newDraft, db } = await setup();
    const draftId = await newDraft();
    const { factory, state } = fakeAdapter({ throwAppendFailed: true, inSent: false });
    const lines: string[] = [];
    const log = { info() {}, warn(ev: string) { lines.push(ev); }, error() {}, debug() {} } as never;

    const res = await svc.send(ctx, draftId, "append-failed", { openSendAdapter: factory, log });

    expect(res.status, "a delivered message was recorded as ambiguous because its Sent copy failed").toBe("sent");
    expect(state.probed.length, "the Sent folder was probed for a message the adapter said it delivered").toBe(0);
    const [row] = await db.select().from(outboundSends).where(eq(outboundSends.draftId, draftId));
    expect(row!.status).toBe("sent");
    expect(row!.providerMessageId).toBe(state.sentIds[0]);
    expect(lines, "the missing copy is not said anywhere").toContain("send_sent_copy_append_failed");
  });

  it("cross-account draft → 404, and the adapter is never opened", async () => {
    const { ctxB, newDraft } = await setup();
    const draftId = await newDraft();                          // belongs to account A
    const { factory, state } = fakeAdapter();
    await expect(svc.send(ctxB, draftId, "x", { openSendAdapter: factory }))
      .rejects.toMatchObject({ httpStatus: 404 });
    expect(state.sendCalls).toBe(0);
  });

  it("an already-sent draft cannot be re-sent into a duplicate under a NEW key → 409, no resend, no orphan row", async () => {
    const { db, ctx, newDraft } = await setup();
    const draftId = await newDraft();
    const { factory, state } = fakeAdapter();
    await svc.send(ctx, draftId, "first", { openSendAdapter: factory });  // draft → sent
    expect(state.sendCalls).toBe(1);

    await expect(svc.send(ctx, draftId, "second", { openSendAdapter: factory }))
      .rejects.toMatchObject({ httpStatus: 409 });
    expect(state.sendCalls).toBe(1);                            // no second send
    const rows = await db.select().from(outboundSends).where(eq(outboundSends.draftId, draftId));
    expect(rows).toHaveLength(1);                               // the 409 rolled back its reservation
  });

  it("a draft with no recipients → 400", async () => {
    const { db, ctx, mailboxId, A } = await setup();
    const [d] = await db.insert(drafts).values({
      accountId: A, mailboxId, subject: "s", body: "b", status: "draft",
    }).returning();
    const { factory, state } = fakeAdapter();
    await expect(svc.send(ctx, d!.id, "no-to", { openSendAdapter: factory }))
      .rejects.toMatchObject({ httpStatus: 400 });
    expect(state.sendCalls).toBe(0);
    const rows = await db.select().from(outboundSends).where(and(eq(outboundSends.draftId, d!.id)));
    expect(rows).toHaveLength(0);                               // no orphan reservation
  });
});

/**
 * RFC 5322 §3.6.4 — References is the parent's chain PLUS the parent, not the parent alone.
 *
 * The shipped code sent `references: inReplyTo`. A recipient whose client threads on the
 * LEFTMOST reference then anchors the reply mid-chain and mints a second conversation for one
 * exchange — and our own ingest threads on the leftmost entry precisely because that is the
 * behaviour that converges (`threads.rootMessageIdHeader`). We were sending other people mail
 * we would have mis-threaded ourselves.
 *
 * We do not persist the arriving `References` header, so the full chain is unavailable; root +
 * parent is what the data supports and it is what carries the meaning. These guards assert
 * that contract, including its ORDER, which is the half that actually matters.
 */
describe("SendService — reply threading (RFC 5322 §3.6.4)", () => {
  async function replyTo(opts: { root: string | null; parentHeader: string }) {
    const { db, ctx, mailboxId, A } = await setup();
    const [th] = await db.insert(threads)
      .values({ accountId: A, subject: "Re: hi", rootMessageIdHeader: opts.root })
      .returning();
    const [parent] = await db.insert(messages).values({
      accountId: A, mailboxId, subject: "hi", messageIdHeader: opts.parentHeader,
      threadId: th!.id, nativeLocator: `INBOX:${randomUUID()}`,
      bodyHash: randomUUID(), dedupKey: opts.parentHeader,
    }).returning();
    const [d] = await db.insert(drafts).values({
      accountId: A, mailboxId, subject: "Re: hi", body: "Thanks!",
      to: [{ name: null, address: "you@example.com" }], status: "draft",
      inReplyToMessageId: parent!.id,
    }).returning();
    const { factory, state } = fakeAdapter();
    const sent: OutboundMessage[] = [];
    const spy: OpenSendAdapter = async () => {
      const a = await factory();
      return { ...a, async send(m: OutboundMessage) { sent.push(m); return a.send(m); } };
    };
    await svc.send(ctx, d!.id, "k-" + randomUUID(), { openSendAdapter: spy });
    expect(state.sendCalls).toBe(1);
    return sent[0]!;
  }

  it("carries the thread ROOT before the parent — a mid-chain reply keeps its conversation", async () => {
    const msg = await replyTo({ root: "<root@a.invalid>", parentHeader: "<parent@a.invalid>" });
    expect(msg.inReplyTo).toBe("<parent@a.invalid>");
    // Order is the assertion. `<parent> <root>` would anchor leftmost-threading clients on the
    // wrong id, which is the whole defect wearing different clothes.
    expect(msg.references).toBe("<root@a.invalid> <parent@a.invalid>");
  });

  it("does not repeat one id twice when replying to the root itself", async () => {
    const msg = await replyTo({ root: "<root@a.invalid>", parentHeader: "<root@a.invalid>" });
    expect(msg.references).toBe("<root@a.invalid>");
  });

  it("falls back to the parent alone when the thread has no root header", async () => {
    const msg = await replyTo({ root: null, parentHeader: "<parent@a.invalid>" });
    expect(msg.references).toBe("<parent@a.invalid>");
  });

  it("a message that is not a reply carries neither header", async () => {
    const { db, ctx, mailboxId, A } = await setup();
    const [d] = await db.insert(drafts).values({
      accountId: A, mailboxId, subject: "new", body: "b",
      to: [{ name: null, address: "you@example.com" }], status: "draft",
    }).returning();
    const sent: OutboundMessage[] = [];
    const { factory } = fakeAdapter();
    const spy: OpenSendAdapter = async () => {
      const a = await factory();
      return { ...a, async send(m: OutboundMessage) { sent.push(m); return a.send(m); } };
    };
    await svc.send(ctx, d!.id, "k-" + randomUUID(), { openSendAdapter: spy });
    expect(sent[0]!.inReplyTo).toBeUndefined();
    expect(sent[0]!.references).toBeUndefined();
  });
});

/** The Sent copy as the real adapter builds it (`buildRaw` over `outboundToMail`). */
function composed(msg: OutboundMessage): Promise<Buffer> {
  const mail = outboundToMail(msg, msg.messageId!, new Date("2026-07-28T12:00:00Z"));
  return new Promise((resolve, reject) => {
    new MailComposer({ ...mail, disableFileAccess: true, disableUrlAccess: true }).compile()
      .build((err: Error | null, raw: Buffer) => (err ? reject(err) : resolve(raw)));
  });
}

/**
 * A SLOW SUBMISSION, over a double that fails the way the real adapter does: the end of the
 * message waits for `beforeRelease`, the IMAP leg dialled before SMTP idles out while the 250 is
 * slow (its `isLive` reads false and every command throws `NoConnection`), and a fresh dial works.
 */
function slowSmtp(o: {
  copyDiesOnFirst?: boolean; dropMidUpload?: boolean; lostReply?: boolean; reopenUnreachable?: boolean; bodyBytes?: number;
  /** The first connection's APPEND never answers: before it lands, or after. */
  appendHangs?: "before" | "after";
  /** Every APPEND is answered with this refusal. */
  appendRefuses?: () => Error;
  /** The copy is the message composed as the real adapter composes it, files and all. */
  composes?: boolean;
} = {}) {
  const sentFolder: string[] = [];
  const state = { dials: 0, released: 0, delivered: 0, looks: [] as boolean[], probes: 0, raws: [] as Buffer[], filed: [] as Buffer[], forceCloses: 0 };
  const dead = () => Object.assign(new Error("Connection not available"), { code: "NoConnection" });
  const factory: OpenSendAdapter = async () => {
    state.dials += 1;
    const n = state.dials;
    if (n > 1 && o.reopenUnreachable) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    let live = true;
    return {
      async send(msg: OutboundMessage, opts?: SendOptions) {
        await new Promise((r) => { setTimeout(r, 20); });
        if (o.dropMidUpload) {
          throw new SendNotSubmitted("data", Object.assign(new Error("Connection closed unexpectedly"), { code: "ECONNECTION" }));
        }
        await opts?.beforeRelease?.();
        state.released += 1;
        if (o.copyDiesOnFirst || o.lostReply) live = false;   // the IMAP leg idled out under the slow 250
        if (o.lostReply) throw Object.assign(new Error("Timeout"), { code: "ETIMEDOUT" });
        state.delivered += 1;
        // The padding is incompressible, like an attachment: the store's size readings depend on it.
        const pad = randomBytes(Math.ceil(((o.bodyBytes ?? 0) * 3) / 4)).toString("base64").slice(0, o.bodyBytes ?? 0);
        const raw = o.composes ? await composed(msg)
          : Buffer.from(`Message-ID: ${msg.messageId!}\r\nTo: you@example.com\r\nSubject: Re: hi\r\n\r\nThanks!\r\n${pad}`);
        state.raws.push(raw);
        return opts?.copy === "caller" ? { providerMessageId: msg.messageId!, unfiledCopy: raw } : { providerMessageId: msg.messageId! };
      },
      async fileSentCopy(raw: Buffer, id: string, look?: { look?: boolean }) {
        if (!live) throw dead();
        state.looks.push(look?.look === true);
        if (look?.look === true && sentFolder.includes(id)) return null;
        if (o.appendRefuses) throw o.appendRefuses();
        if (n === 1 && o.appendHangs === "before") return new Promise<never>(() => undefined);
        sentFolder.push(id);
        state.filed.push(raw);
        if (n === 1 && o.appendHangs === "after") return new Promise<never>(() => undefined);
        return { locator: { folder: "Sent", ref: `9:${sentFolder.length}` }, raw };
      },
      // The old adapter's answer on a dead connection: "not there".
      async messageInSent(id: string) { state.probes += 1; if (!live && n > 1) throw dead(); return live && sentFolder.includes(id); },
      isLive: () => live,
      async close() { live = false; },
      forceClose() { state.forceCloses += 1; live = false; },
    };
  };
  return { factory, state, sentFolder };
}

/**
 * The real adapter over a link that carries `rate` bytes a second (bytes wait in the socket's own
 * write queue, as on a phone), to a submission server that drops the connection after `dropAt`
 * bytes of DATA. Its Sent folder never holds the message.
 */
async function slowLinkSmtp(rate: number, dropAt: number) {
  const seen = { dataBytes: 0, mark: false };
  const server = net.createServer((s) => {
    s.on("error", () => undefined);
    s.write("220 fake ESMTP\r\n");
    let inData = false;
    let buf = "";
    s.on("data", (d: Buffer) => {
      buf = inData ? (buf + d.toString("latin1")).slice(-8) : buf + d.toString("latin1");
      if (inData) {
        seen.dataBytes += d.length;
        seen.mark ||= buf.includes("\r\n.\r\n");
        if (seen.dataBytes > dropAt) s.destroy();
        return;
      }
      for (let i = buf.indexOf("\r\n"); i >= 0 && !inData; i = buf.indexOf("\r\n")) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (/^DATA/i.test(line)) { s.write("354 go\r\n"); inData = true; buf = ""; }
        else s.write(/^EHLO/i.test(line) ? "250-fake\r\n250 AUTH PLAIN\r\n" : /^AUTH/i.test(line) ? "235 ok\r\n" : "250 ok\r\n");
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as net.AddressInfo).port;
  const factory: OpenSendAdapter = async () => {
    const imap = { list: async () => [{ path: "INBOX", delimiter: "/", flags: new Set() }], on: () => undefined, logout: async () => undefined, close: () => undefined };
    const a = new ImapAdapter({
      host: "127.0.0.1", port: 1, secure: false, auth: { user: "u", pass: "p" },
      smtp: { host: "127.0.0.1", port, secure: false, allowInsecure: true, auth: { user: "u", pass: "p" } },
    } as never, { client: imap as never });
    await a.connect();
    (a as unknown as { transporter: { getSocket: unknown } }).transporter.getSocket = (_o: unknown, cb: (e: null, s: { connection: Duplex }) => void) => {
      const sock = net.connect(port, "127.0.0.1", () => cb(null, { connection: link }));
      const link = new Duplex({
        write(chunk: Buffer, _e, done) { setTimeout(() => { if (!sock.destroyed) sock.write(chunk); done(); }, (chunk.length / rate) * 1000); },
        read() { /* pushed from the socket */ },
      });
      Object.assign(link, { setTimeout: () => link, setKeepAlive: () => link });
      sock.on("data", (d: Buffer) => link.push(d)).on("error", () => undefined).on("close", () => link.destroy());
    };
    return {
      send: (m: OutboundMessage, o?: SendOptions) => a.send(m, o), fileSentCopy: async () => null,
      messageInSent: async () => false, isLive: () => true, close: async () => undefined,
    };
  };
  return { factory, seen, close: () => server.close() };
}

describe("a slow submission: the Sent copy follows every accepted send exactly once", () => {
  const quick = { graceMs: 2_000, deadlineMs: 2_000, waitsMs: [0, 10, 10] };

  it("the first connection's copy dies; the reopened one files exactly one copy, projected, `sentCopy: filed`", async () => {
    const { db, ctx, newDraft } = await setup();
    const draftId = await newDraft();
    const smtp = slowSmtp({ copyDiesOnFirst: true });
    const res = await svc.send(ctx, draftId, "slow-1", {
      openSendAdapter: smtp.factory, copyTiming: quick, resolveStorageCap: async () => UNMETERED_STORAGE_CAP,
    });
    expect({ status: res.status, sentCopy: res.sentCopy }).toEqual({ status: "sent", sentCopy: "filed" });
    expect(smtp.state).toMatchObject({ delivered: 1, dials: 2, looks: [true] });
    expect(smtp.sentFolder, "one copy, under the minted id").toEqual([res.providerMessageId]);
    const [row] = await db.select().from(outboundSends).where(eq(outboundSends.draftId, draftId));
    expect({ status: row!.status, offerState: row!.offerState }).toEqual({ status: "sent", offerState: "complete" });
    const mirrored = await db.select({ id: messages.id }).from(messages)
      .where(eq(messages.messageIdHeader, res.providerMessageId!.replace(/[<>]/g, "")));
    expect(mirrored, "the copy is projected").toHaveLength(1);
  });

  it("on a host that outlives the answer, a copy that cannot land yet answers `pending` and is filed after", async () => {
    const { ctx, newDraft } = await setup();
    const draftId = await newDraft();
    const smtp = slowSmtp({ copyDiesOnFirst: true });
    const res = await svc.send(ctx, draftId, "slow-2", {
      openSendAdapter: smtp.factory, copyOutlivesAnswer: true, copyTiming: { graceMs: 0, deadlineMs: 0, waitsMs: [50] },
    });
    expect({ status: res.status, sentCopy: res.sentCopy }).toEqual({ status: "sent", sentCopy: "pending" });
    for (let i = 0; i < 100 && smtp.sentFolder.length === 0; i += 1) await new Promise((r) => { setTimeout(r, 10); });
    expect(smtp.sentFolder).toEqual([res.providerMessageId]);
  });

  it("a connection dropped mid-upload is `failed` and the draft a draft again; the key's replay says why", async () => {
    const { db, ctx, newDraft } = await setup();
    const draftId = await newDraft();
    const smtp = slowSmtp({ dropMidUpload: true });
    const out = await svc.send(ctx, draftId, "slow-3", { openSendAdapter: smtp.factory }).then((r) => r, (e: unknown) => e);
    expect(out).toMatchObject({ code: "send_upload_dropped", httpStatus: 424, retryable: false });
    expect((out as Error).message).toBe(SEND_UPLOAD_DROPPED_SENTENCE);
    const [row] = await db.select().from(outboundSends).where(eq(outboundSends.draftId, draftId));
    expect({ status: row!.status, retryRefusal: row!.retryRefusal }).toEqual({ status: "failed", retryRefusal: "send_upload_dropped" });
    expect((await db.select().from(drafts).where(eq(drafts.id, draftId)))[0]!.status).toBe("draft");
    const replay = await svc.send(ctx, draftId, "slow-3", { openSendAdapter: smtp.factory }).then((r) => r, (e: unknown) => e);
    expect(replay).toMatchObject({ code: "send_upload_dropped" });
    expect(smtp.state.delivered).toBe(0);
  });

  it("over the real adapter, a photo on a slow link dropped half-way is `send_upload_dropped`, the draft a draft again", async () => {
    const { db, ctx, newDraft } = await setup();
    const draftId = await newDraft();
    const smtp = await slowLinkSmtp(2_000_000, 450_000);
    const photo = { filename: "photo.jpg", contentType: "image/jpeg", content: Buffer.alloc(684 * 1024, 7) };
    const out = await svc.send(ctx, draftId, "slow-5", { openSendAdapter: smtp.factory }, { attachments: [photo] })
      .then((r) => r, (e: unknown) => e);
    smtp.close();
    expect(out).toMatchObject({ code: "send_upload_dropped" });
    expect(smtp.seen.mark, "the server never received the end of the message").toBe(false);
    const [row] = await db.select().from(outboundSends).where(eq(outboundSends.draftId, draftId));
    expect({ status: row!.status, draft: (await db.select().from(drafts).where(eq(drafts.id, draftId)))[0]!.status })
      .toEqual({ status: "failed", draft: "draft" });
  });

  it("an unanswered 250 on a dead connection is probed on a fresh one; unreachable there, it stays `pending` (`queued`)", async () => {
    const { db, ctx, newDraft } = await setup();
    const draftId = await newDraft();
    const smtp = slowSmtp({ lostReply: true, reopenUnreachable: true });
    const res = await svc.send(ctx, draftId, "slow-4", { openSendAdapter: smtp.factory });
    expect(res.status).toBe("queued");
    expect(smtp.state.probes, "the dead connection's \"not there\" is never asked").toBe(0);
    expect(smtp.state.dials).toBe(2);
    const [row] = await db.select().from(outboundSends).where(eq(outboundSends.draftId, draftId));
    expect({ status: row!.status, offerState: row!.offerState }).toEqual({ status: "pending", offerState: "complete" });
  });
});

/**
 * THE OWED COPY ON DISK: a delivered send whose copy cannot land is recorded, answered `pending`,
 * and filed once by the late pass of a later engine (a new `SendService` stands in for the restart).
 */
describe("a delivered send's Sent copy, owed on disk until it is filed", () => {
  const cap = async (): Promise<StorageCap> => UNMETERED_STORAGE_CAP;
  const uploadBackedPolicy = { files: false, endsWithAnswer: true, stagedFiles: true };
  const owedRows = async (db: Awaited<ReturnType<typeof setup>>["db"]) => db.select().from(outboundSentCopies);
  /** Delivered, its copy dead on the lease and the re-dial refused: answered, the copy owed. */
  async function owedSend(
    more: Record<string, unknown> = { keepOwedCopy: true, copyOutlivesAnswer: true }, bodyBytes = 0,
    mail: Parameters<typeof slowSmtp>[0] = {}, input: Record<string, unknown> = {},
  ) {
    const w = await setup();
    const draftId = await w.newDraft();
    const opts = { copyDiesOnFirst: true, reopenUnreachable: true, bodyBytes, ...mail };
    const smtp = slowSmtp(opts);
    const sentAt = Date.now();
    const res = await svc.send(w.ctx, draftId, `owed-${randomUUID()}`, {
      openSendAdapter: smtp.factory, resolveStorageCap: cap, copyTiming: { graceMs: 2_000, deadlineMs: 2_000, waitsMs: [0] }, ...more,
    }, input as never);
    const forceClosedBy = smtp.state.forceCloses;
    return { ...w, draftId, smtp, res, sentAt, forceClosedBy, reachable: () => { opts.reopenUnreachable = false; } };
  }
  /** The server's late pass, as a restarted host runs it (a new `SendService`). */
  const serverPass = (o: Awaited<ReturnType<typeof owedSend>>, more: Partial<Parameters<typeof runOwedSentCopyPass>[1]> = {}) =>
    runOwedSentCopyPass(bindDb(o.db, { account: null }), { openSendAdapter: o.smtp.factory, resolveStorageCap: cap, sends: new SendService(), now: () => NOW, ...more });
  it.each(["device", "server"])("restarts with only a dormant confirmed copy on the %s", async (store) => {
    const o = await owedSend();
    const [head] = await owedRows(o.db);
    await o.db.update(outboundSentCopies).set({
      nextAttemptAt: SEND_COPY_OWED_STAGED_NOT_DUE, filesUntil: SEND_COPY_OWED_STAGED_NOT_DUE,
    }).where(eq(outboundSentCopies.sendId, head!.sendId));
    o.reachable();
    const now = () => new Date(NOW.getTime() + 600_000);
    const drain = () => store === "server" ? serverPass(o, { now }) : new SendService().fileOwedCopies({ ...o.ctx, now }, head!.mailboxId, {
      openSendAdapter: o.smtp.factory, resolveStorageCap: cap,
    });
    expect((await drain()).filed).toBe(1);
    expect((await drain()).filed).toBe(0);
    expect(o.smtp.sentFolder).toEqual([o.res.providerMessageId]);
    expect(o.smtp.state.looks.at(-1)).toBe(true);
    expect(o.smtp.state.delivered).toBe(1);
  });

  const MIN = 60_000;
  const HOUR = 60 * MIN;
  /** Cloud's clock: the next poke is armed five minutes and its jitter after the last one started. */
  const POKE_MS = 5 * MIN + 15_000;
  /** The first `steps` waits of a mailbox's ladder (its last repeats), each with the poke after it. */
  const ladderSteps = (steps: number): number => Array.from({ length: steps }, (_, i) =>
    SENT_COPY_MAILBOX_WAITS_MS[Math.min(i, SENT_COPY_MAILBOX_WAITS_MS.length - 1)]! + POKE_MS).reduce((s, ms) => s + ms, 0);
  /** A NO as imapflow raises it: the response code on the error, not only in its text. */
  const refusedWith = (code: string): Error =>
    Object.assign(new Error(`NO [${code}] refused`), { responseStatus: "NO", serverResponseCode: code });
  /** A NO that names no code: the server refused, and said nothing of why. */
  const refusedNo = (): Error => Object.assign(new Error("NO refused"), { responseStatus: "NO" });
  /** A letter carrying a file, as its owed bytes hold it. */
  const withFile = (id: string): string => [
    `Message-ID: ${id}`, "MIME-Version: 1.0", 'Content-Type: multipart/mixed; boundary="b"', "",
    "--b", "Content-Type: text/plain", "", "Thanks", "--b", "Content-Type: application/pdf",
    'Content-Disposition: attachment; filename="plan.pdf"', "Content-Transfer-Encoding: base64", "", "JVBERi0xLjQ=", "--b--", "",
  ].join("\r\n");
  /** An owed copy as a send door leaves it: `sent`, recorded `i` seconds after NOW, due at NOW (or `due`). */
  const oweRow = async (
    w: Awaited<ReturnType<typeof setup>>, i: number,
    o: { due?: number; accountId?: string; mailboxId?: string; file?: boolean; attempts?: number } = {},
  ): Promise<string> => {
    const id = `<${randomUUID()}@lichtgrat.example>`;
    const accountId = o.accountId ?? w.A;
    const [s] = await w.db.insert(outboundSends).values({
      accountId, idempotencyKey: `owed-${randomUUID()}`, mintedMessageId: id, providerMessageId: id, status: "sent",
    }).returning();
    await w.db.insert(outboundSentCopies).values({
      sendId: s!.id, accountId, mailboxId: o.mailboxId ?? w.mailboxId, nextAttemptAt: new Date(o.due ?? NOW.getTime()),
      createdAt: new Date(NOW.getTime() + i * 1000), attempts: o.attempts ?? 0,
      rawB64: Buffer.from(o.file === true ? withFile(id) : `Message-ID: ${id}\r\n\r\nThanks\r\n`).toString("base64"),
    });
    return id;
  };
  /**
   * The server's pokes from `clock.at`: one {@link POKE_MS} after the last started, or when the next owed row or
   * letter is due, whichever is later (`cadence`: the first of Cloud's pokes, every {@link POKE_MS}, at or after
   * it). A letter (`letters`, its time) is recorded owed when its time comes, due a minute later as Cloud's door
   * leaves it, its id added to `recorded` then. Until nothing is owed and no letter is left, or past `until`.
   */
  const pokeUntilFiled = async (
    w: Awaited<ReturnType<typeof setup>>, open: OpenSendAdapter, clock: { at: number },
    more: Partial<Parameters<typeof runOwedSentCopyPass>[1]> = {},
    o: { letters?: number[]; until?: number; cadence?: boolean; recorded?: string[] } = {},
  ) => {
    const sum = { passes: 0, gaveUp: 0, dropped: 0, letters: o.recorded ?? [] };
    const letters = [...(o.letters ?? [])];
    while (sum.passes < 2_000) {
      while (letters.length > 0 && letters[0]! <= clock.at) {
        const at = letters.shift()!;
        sum.letters.push(await oweRow(w, (at - NOW.getTime()) / 1000, { due: at + MIN }));
      }
      const started = clock.at;
      const r = await runOwedSentCopyPass(bindDb(w.db, { account: null }), {
        openSendAdapter: open, resolveStorageCap: cap, sends: new SendService(), now: () => new Date(clock.at), ...more,
      });
      sum.passes += 1;
      sum.gaveUp += r.gaveUp;
      sum.dropped += r.dropped;
      const due = (await owedRows(w.db)).filter((row) => row.seq === 0).map((row) => row.nextAttemptAt.getTime());
      if (due.length === 0 && letters.length === 0) break;
      const next = Math.min(...due, letters[0] ?? Infinity);
      clock.at = o.cadence === true
        ? started + POKE_MS * Math.max(1, Math.ceil((next - started) / POKE_MS))
        : Math.max(started + POKE_MS, next);
      if (o.until !== undefined && clock.at > o.until) break;
    }
    return sum;
  };

  it("is answered `pending`, and a later engine files it once with the delivered bytes, projected", async () => {
    const o = await owedSend();
    expect({ status: o.res.status, sentCopy: o.res.sentCopy }).toEqual({ status: "sent", sentCopy: "pending" });
    expect(await owedRows(o.db)).toHaveLength(1);
    o.reachable();
    const out = await new SendService().fileOwedCopies(o.ctx, o.mailboxId, { openSendAdapter: o.smtp.factory, resolveStorageCap: cap });
    expect(out).toEqual({ filed: 1, dropped: 0, failed: 0 });
    expect(o.smtp.state.looks, "the late filing looks in Sent first").toEqual([true]);
    expect(o.smtp.sentFolder).toEqual([o.res.providerMessageId]);
    expect(o.smtp.state.filed[0]!.equals(o.smtp.state.raws[0]!), "the filed bytes are the delivered bytes").toBe(true);
    expect(o.smtp.state.released, "the pass never submits").toBe(1);
    const mirrored = await o.db.select({ id: messages.id }).from(messages)
      .where(eq(messages.messageIdHeader, o.res.providerMessageId!.replace(/[<>]/g, "")));
    expect(mirrored, "the copy is projected").toHaveLength(1);
    expect(await owedRows(o.db)).toEqual([]);
    const again = await new SendService().fileOwedCopies(o.ctx, o.mailboxId, { openSendAdapter: o.smtp.factory, resolveStorageCap: cap });
    expect({ again, dials: o.smtp.state.dials, folder: o.smtp.sentFolder.length }).toEqual({ again: { filed: 0, dropped: 0, failed: 0 }, dials: 3, folder: 1 });
  });

  it("a 14 MB message's copy is kept and filed byte for byte (the desktop store refuses one 17 MB value)", async () => {
    const o = await owedSend(undefined, 14 * 1024 * 1024);
    expect(o.res.sentCopy).toBe("pending");
    o.reachable();
    const out = await new SendService().fileOwedCopies(o.ctx, o.mailboxId, { openSendAdapter: o.smtp.factory, resolveStorageCap: cap });
    expect(out.filed).toBe(1);
    expect(o.smtp.state.filed[0]!.equals(o.smtp.state.raws[0]!), "the filed bytes are the delivered bytes").toBe(true);
    expect(await o.db.select({ id: outboundSentCopies.sendId }).from(outboundSentCopies)).toEqual([]);
  }, 60_000);

  it("a copy whose APPEND landed before the engine went is found in Sent, and nothing is appended", async () => {
    const o = await owedSend();
    o.smtp.sentFolder.push(o.res.providerMessageId!);
    o.reachable();
    const out = await new SendService().fileOwedCopies(o.ctx, o.mailboxId, { openSendAdapter: o.smtp.factory, resolveStorageCap: cap });
    expect(out.filed).toBe(1);
    expect(o.smtp.sentFolder, "a second copy").toEqual([o.res.providerMessageId]);
    expect(await owedRows(o.db)).toEqual([]);
  });

  it("a copy still in its in-memory back-off is left to it: one copy in the end", async () => {
    const w = await setup();
    const draftId = await w.newDraft();
    const opts = { copyDiesOnFirst: true, reopenUnreachable: true };
    const smtp = slowSmtp(opts);
    const res = await svc.send(w.ctx, draftId, "owed-backoff", {
      openSendAdapter: smtp.factory, resolveStorageCap: cap, keepOwedCopy: true, copyOutlivesAnswer: true,
      copyTiming: { graceMs: 0, deadlineMs: 0, waitsMs: [0, 300] },
    });
    expect(res.sentCopy).toBe("pending");
    for (let i = 0; i < 100 && (smtp.state.dials < 2 || (await owedRows(w.db)).length === 0); i += 1) await new Promise((r) => { setTimeout(r, 5); });
    opts.reopenUnreachable = false;
    const out = await svc.fileOwedCopies(w.ctx, w.mailboxId, { openSendAdapter: smtp.factory, resolveStorageCap: cap });
    expect(out, "the pass took a copy this process is filing").toEqual({ filed: 0, dropped: 0, failed: 0 });
    for (let i = 0; i < 100 && smtp.sentFolder.length === 0; i += 1) await new Promise((r) => { setTimeout(r, 10); });
    expect(smtp.sentFolder).toEqual([res.providerMessageId]);
    for (let i = 0; i < 100 && (await owedRows(w.db)).length > 0; i += 1) await new Promise((r) => { setTimeout(r, 10); });
    expect(await owedRows(w.db)).toEqual([]);
  });

  it("files nothing for a send no longer recorded `sent`, or gone, and drops the row", async () => {
    const o = await owedSend();
    o.reachable();
    await o.db.update(outboundSends).set({ status: "unverified" }).where(eq(outboundSends.draftId, o.draftId));
    const out = await new SendService().fileOwedCopies(o.ctx, o.mailboxId, { openSendAdapter: o.smtp.factory, resolveStorageCap: cap });
    expect({ out, folder: o.smtp.sentFolder, rows: await owedRows(o.db) }).toEqual({ out: { filed: 0, dropped: 1, failed: 0 }, folder: [], rows: [] });
    const p = await owedSend();
    p.reachable();
    await p.db.delete(outboundSends).where(eq(outboundSends.draftId, p.draftId));
    await new SendService().fileOwedCopies(p.ctx, p.mailboxId, { openSendAdapter: p.smtp.factory, resolveStorageCap: cap });
    expect({ folder: p.smtp.sentFolder, rows: await owedRows(p.db) }).toEqual({ folder: [], rows: [] });
  });

  it("a refusing server: each failure waits its turn, a failed dial costs nothing, and the eighth gives up", async () => {
    const o = await owedSend();
    let clock = NOW.getTime();
    const ctx = { ...o.ctx, now: () => new Date(clock) };
    const tries = { dials: 0, files: 0, sends: 0, dial: "ok" as "ok" | "refused" };
    const refusing: OpenSendAdapter = async () => {
      tries.dials += 1;
      if (tries.dial === "refused") throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
      return {
        async send() { tries.sends += 1; return { providerMessageId: "x" }; },
        async fileSentCopy() { tries.files += 1; throw new Error("NO [OVERQUOTA] mailbox full"); },
        async messageInSent() { return false; },
        async close() { /* nothing held */ },
      };
    };
    const pass = () => new SendService().fileOwedCopies(ctx, o.mailboxId, { openSendAdapter: refusing, resolveStorageCap: cap });
    tries.dial = "refused";
    expect(await pass()).toEqual({ filed: 0, dropped: 0, failed: 0 });
    expect((await owedRows(o.db))[0]!.attempts, "a failed dial is no attempt").toBe(0);
    tries.dial = "ok";
    for (let n = 1; n < SEND_COPY_OWED_MAX_ATTEMPTS; n += 1) {
      expect(await pass()).toEqual({ filed: 0, dropped: 0, failed: 1 });
      const [row] = await owedRows(o.db);
      const wait = SEND_COPY_OWED_WAITS_MS[Math.min(n, SEND_COPY_OWED_WAITS_MS.length) - 1]!;
      expect({ attempts: row!.attempts, next: row!.nextAttemptAt.getTime() }).toEqual({ attempts: n, next: clock + wait });
      clock += wait - 1;
      expect(await pass(), "retried before its time").toEqual({ filed: 0, dropped: 0, failed: 0 });
      clock += 1;
    }
    expect(await pass()).toEqual({ filed: 0, dropped: 0, failed: 1 });
    expect(await owedRows(o.db), "given up at the eighth failure").toEqual([]);
    expect({ files: tries.files, sends: tries.sends }).toEqual({ files: SEND_COPY_OWED_MAX_ATTEMPTS, sends: 0 });
  });

  it("the local engine: a full mailbox spends no attempt, its copies wait ten minutes as one, and a copy past seven days is given up", async () => {
    const w = await setup();
    const ids = [await oweRow(w, 0), await oweRow(w, 1), await oweRow(w, 2, { due: NOW.getTime() + 3 * HOUR })];
    let clock = NOW.getTime();
    const ctx = { ...w.ctx, now: () => new Date(clock) };
    const lines: string[] = [];
    const log = createLogger({ service: "send", sink: (l) => { lines.push(l); } });
    const tries: string[] = [];
    const full: OpenSendAdapter = async () => ({
      async send() { throw new Error("never"); },
      async fileSentCopy(_raw: Buffer, id: string) { tries.push(id); throw refusedWith("OVERQUOTA"); },
      async messageInSent() { return false; },
      async close() { /* nothing held */ },
    });
    const drain = () => new SendService().fileOwedCopies(ctx, w.mailboxId, { openSendAdapter: full, resolveStorageCap: cap, log });
    const waits = async () => (await owedRows(w.db)).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((r) => ({ own: r.attempts, next: (r.nextAttemptAt.getTime() - clock) / MIN }));
    // Twelve refusals, past the copy's own eight.
    for (let n = 0; n < 12; n += 1) {
      expect(await drain()).toEqual({ filed: 0, dropped: 0, failed: 1 });
      const start = clock;
      expect(await waits(), `after refusal ${n + 1}`).toEqual([
        { own: 0, next: 10 }, { own: 0, next: 10 }, { own: 0, next: (NOW.getTime() + 3 * HOUR - start) / MIN },
      ]);
      clock += 10 * MIN - 1;
      expect(await drain(), "tried before its time").toEqual({ filed: 0, dropped: 0, failed: 0 });
      clock += 1;
    }
    expect(new Set(tries), "the mailbox is asked by its oldest copy").toEqual(new Set([ids[0]]));
    clock = NOW.getTime() + SEND_COPY_OWED_HOLD_MS + MIN;
    expect(await drain()).toEqual({ filed: 0, dropped: 0, failed: 1 });
    expect((await owedRows(w.db)).length, "the copy past seven days given up").toBe(2);
    const missing = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.event === "send_sent_copy_missing");
    expect(missing).toMatchObject([{ reason: "held_too_long", kind: "full" }]);
  });

  it("the local engine: a copy filed in Sent makes the copies its mailbox still owes due at once", async () => {
    const w = await setup();
    const first = await oweRow(w, 0);
    const waiting = await oweRow(w, 1, { due: NOW.getTime() + 6 * HOUR, attempts: 2 });
    const filed: string[] = [];
    const open: OpenSendAdapter = async () => ({
      async send() { throw new Error("never"); },
      async fileSentCopy(_raw: Buffer, id: string) { filed.push(id); return null; },
      async messageInSent() { return false; },
      async close() { /* nothing held */ },
    });
    const drain = () => new SendService().fileOwedCopies(w.ctx, w.mailboxId, { openSendAdapter: open, resolveStorageCap: cap });
    expect(await drain()).toEqual({ filed: 1, dropped: 0, failed: 0 });
    expect((await owedRows(w.db)).map((r) => ({ next: r.nextAttemptAt.getTime(), own: r.attempts }))).toEqual([{ next: NOW.getTime(), own: 2 }]);
    expect(await drain()).toEqual({ filed: 1, dropped: 0, failed: 0 });
    expect(filed).toEqual([first, waiting]);
  });

  it.each([
    ["TOOBIG", false, 0], ["APPENDLIMIT", false, 0], ["LIMIT", true, 0],
    // No file to make it a size verdict: one more of its own attempts.
    ["LIMIT", false, 1],
  ] as const)("the local engine: a copy refused %s (carrying a file: %s) as 1.0.1 left it is kept %i times", async (code, file, kept) => {
    const w = await setup();
    await oweRow(w, 0, { file, attempts: 3 });
    const lines: string[] = [];
    const log = createLogger({ service: "send", sink: (l) => { lines.push(l); } });
    const open: OpenSendAdapter = async () => ({
      async send() { throw new Error("never"); },
      async fileSentCopy() { throw refusedWith(code); },
      async messageInSent() { return false; },
      async close() { /* nothing held */ },
    });
    expect(await new SendService().fileOwedCopies(w.ctx, w.mailboxId, { openSendAdapter: open, resolveStorageCap: cap, log }))
      .toEqual({ filed: 0, dropped: 0, failed: 1 });
    expect((await owedRows(w.db)).map((r) => r.attempts)).toEqual(kept === 0 ? [] : [4]);
    const said = lines.map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.event === "send_sent_copy_missing" || l.event === "send_sent_copy_owed_failed");
    expect(said).toMatchObject([kept === 0 ? { event: "send_sent_copy_missing", kind: "too_big" } : { event: "send_sent_copy_owed_failed", kind: "refused" }]);
  });

  it("deps that keep no owed copy record nothing and a copy that cannot land is `missing`", async () => {
    const o = await owedSend({});
    expect({ status: o.res.status, sentCopy: o.res.sentCopy }).toEqual({ status: "sent", sentCopy: "missing" });
    expect(await owedRows(o.db)).toEqual([]);
  });

  it("self-host: a restart between the accept and the APPEND, then the server's pass files it once", async () => {
    const o = await owedSend({ keepOwedCopy: OWED_COPY_SELF_HOST, copyOutlivesAnswer: true });
    expect({ status: o.res.status, sentCopy: o.res.sentCopy }).toEqual({ status: "sent", sentCopy: "pending" });
    const rows = await owedRows(o.db);
    expect(rows.map((r) => ({ seq: r.seq, due: r.nextAttemptAt.getTime() }))).toEqual([{ seq: 0, due: NOW.getTime() }]);
    o.reachable();
    const out = await serverPass(o);
    expect(out).toEqual({ claimed: 1, filed: 1, dropped: 0, failed: 0, onLadder: 0, deferred: 0, gaveUp: 0, remaining: 0 });
    expect(o.smtp.state.looks.at(-1), "it looks in Sent first").toBe(true);
    expect(o.smtp.sentFolder).toEqual([o.res.providerMessageId]);
    expect(o.smtp.state.filed[0]!.equals(o.smtp.state.raws[0]!), "the delivered bytes").toBe(true);
    expect(o.smtp.state.released, "the pass never submits").toBe(1);
    const mirrored = await o.db.select({ id: messages.id }).from(messages)
      .where(eq(messages.messageIdHeader, o.res.providerMessageId!.replace(/[<>]/g, "")));
    expect(mirrored, "projected once").toHaveLength(1);
    expect(await owedRows(o.db)).toEqual([]);
    const dials = o.smtp.state.dials;
    expect((await serverPass(o)).claimed).toBe(0);
    expect(o.smtp.state.dials, "a second pass does not dial").toBe(dials);
  });

  it("Cloud: a hung APPEND is abandoned at the deadline, and a new instance files it once a minute later", async () => {
    const o = await owedSend({ keepOwedCopy: OWED_COPY_CLOUD, copyTiming: { graceMs: 200, deadlineMs: 200, waitsMs: [0] } }, 0,
      { copyDiesOnFirst: false, appendHangs: "before" });
    expect({ status: o.res.status, sentCopy: o.res.sentCopy }).toEqual({ status: "sent", sentCopy: "pending" });
    expect(o.forceClosedBy, "the hung APPEND's connection is torn down before the answer").toBe(1);
    expect(Date.now() - o.sentAt, "answered by the deadline").toBeLessThan(2_000);
    const due = NOW.getTime() + 200 + SEND_COPY_OWED_SETTLE_MS;
    expect((await owedRows(o.db)).map((r) => r.nextAttemptAt.getTime())).toEqual([due]);
    o.reachable();
    const early = await serverPass(o, { now: () => new Date(due - 1) });
    expect({ claimed: early.claimed, dials: o.smtp.state.dials }).toEqual({ claimed: 0, dials: 1 });
    const out = await serverPass(o, { now: () => new Date(due) });
    expect({ filed: out.filed, folder: o.smtp.sentFolder }).toEqual({ filed: 1, folder: [o.res.providerMessageId] });
    expect(await owedRows(o.db)).toEqual([]);
  });

  it("Cloud: an APPEND that landed before it was abandoned is found in Sent, and nothing is appended", async () => {
    const o = await owedSend({ keepOwedCopy: OWED_COPY_CLOUD, copyTiming: { graceMs: 200, deadlineMs: 200, waitsMs: [0] } }, 0,
      { copyDiesOnFirst: false, appendHangs: "after" });
    expect(o.res.sentCopy).toBe("pending");
    o.reachable();
    const out = await serverPass(o, { now: () => new Date(NOW.getTime() + 200 + SEND_COPY_OWED_SETTLE_MS) });
    expect({ filed: out.filed, appended: o.smtp.state.filed.length, folder: o.smtp.sentFolder.length }).toEqual({ filed: 1, appended: 1, folder: 1 });
    expect(await owedRows(o.db)).toEqual([]);
  });

  it("the upload-backed policy cannot keep an inline photo, and a copy that cannot land is `missing`", async () => {
    const photo = { filename: "photo.jpg", contentType: "image/jpeg", content: Buffer.alloc(1024, 7) };
    const o = await owedSend({ keepOwedCopy: uploadBackedPolicy }, 0, {}, { attachments: [photo] });
    expect({ status: o.res.status, sentCopy: o.res.sentCopy }).toEqual({ status: "sent", sentCopy: "missing" });
    expect(await owedRows(o.db)).toEqual([]);
    const plain = await owedSend({ keepOwedCopy: OWED_COPY_CLOUD });
    expect({ sentCopy: plain.res.sentCopy, rows: (await owedRows(plain.db)).length }).toEqual({ sentCopy: "pending", rows: 1 });
  });

  it("Cloud files the current capture when a reservation has older prepared bytes", async () => {
    const w = await setup();
    const draftId = await w.newDraft();
    const stale = Buffer.from("previous capture").toString("base64");
    const raw = Buffer.from("current capture");
    let sendId: string | undefined;
    const open: OpenSendAdapter = async () => ({
      async send(msg, options) {
        const [attempt] = await w.db.select().from(outboundSends).where(eq(outboundSends.draftId, draftId));
        sendId = attempt!.id;
        await w.db.insert(outboundSentCopies).values({
          sendId, accountId: w.A, mailboxId: w.mailboxId, rawB64: stale,
          nextAttemptAt: SEND_COPY_OWED_STAGED_NOT_DUE, filesUntil: SEND_COPY_OWED_STAGED_NOT_DUE,
        });
        await options?.beforeRelease?.(raw);
        return { providerMessageId: msg.messageId!, unfiledCopy: raw };
      },
      async fileSentCopy() { throw refusedWith("OVERQUOTA"); },
      async messageInSent() { return false; },
      async close() {},
    });
    const answer = await svc.send(w.ctx, draftId, "current-capture", {
      openSendAdapter: open, keepOwedCopy: OWED_COPY_CLOUD,
    }, { attachments: [{ filename: "note.txt", contentType: "text/plain", content: Buffer.from("note") }] });
    expect(answer.sentCopy).toBe("pending");
    let filed: Buffer | undefined;
    const later = await new SendService().fileOwedCopy(w.ctx, { sendId: sendId!, mailboxId: w.mailboxId, attempts: 0 }, async () => ({
      ...await open(w.mailboxId),
      async fileSentCopy(copy) { filed = copy; return null; },
    }), {});
    expect(later.step).toBe("filed");
    expect(filed?.equals(raw)).toBe(true);
  });

  it.each(["before", "after"] as const)("Cloud recovers a photo when the API loses its APPEND reply %s filing", async (appendHangs) => {
    const photo = { filename: "photo.jpg", contentType: "image/jpeg", content: Buffer.alloc(1024, 7) };
    const deadlineMs = 500;
    const o = await owedSend({ keepOwedCopy: OWED_COPY_CLOUD, copyTiming: { deadlineMs, waitsMs: [0] } }, 0,
      { composes: true, copyDiesOnFirst: false, appendHangs }, { attachments: [photo] });
    expect(o.res).toMatchObject({ status: "sent", sentCopy: "pending" });
    expect(await owedRows(o.db)).toHaveLength(1);
    expect(o.forceClosedBy).toBe(1);
    expect(o.smtp.state.filed).toHaveLength(appendHangs === "after" ? 1 : 0);
    o.reachable();
    const afterRestart = { now: () => new Date(NOW.getTime() + deadlineMs + SEND_COPY_OWED_SETTLE_MS) };
    expect((await serverPass(o, afterRestart)).filed).toBe(1);
    expect(o.smtp.sentFolder, "the delivered letter, in its Sent folder").toEqual([o.res.providerMessageId]);
    expect(o.smtp.state.filed).toHaveLength(1);
    expect(o.smtp.state.filed[0]?.equals(o.smtp.state.raws[0]!), "with the delivered bytes, the photo included").toBe(true);
    expect(o.smtp.state.released).toBe(1);
    expect(await owedRows(o.db)).toEqual([]);
    expect((await serverPass(o, afterRestart)).claimed).toBe(0);
  });

  /** A refused APPEND as imapflow 1.7.8 raises Dovecot's answer: no `code`, the server's words in `responseText`. */
  const imapNo = (code: string): Error => Object.assign(new Error("Command failed"), {
    responseStatus: "NO", serverResponseCode: code, responseText: "Mail size is larger than the maximum size allowed by server configuration",
  });
  /** Cloud's door over a server whose every APPEND is refused with `code`; `files`: the letter carries a photo. */
  const refusedCopy = async (code: string | (() => Error), files: boolean, log?: ReturnType<typeof createLogger>) => {
    const photo = { filename: "photo.jpg", contentType: "image/jpeg", content: Buffer.alloc(1024, 7) };
    const o = await owedSend(
      { keepOwedCopy: OWED_COPY_CLOUD, copyTiming: { graceMs: 2_000, deadlineMs: 2_000, waitsMs: [0, 10, 10] }, ...(log ? { log } : {}) }, 0,
      { copyDiesOnFirst: false, reopenUnreachable: false, appendRefuses: typeof code === "string" ? () => imapNo(code) : code },
      files ? { attachments: [photo] } : {},
    );
    return { ...o, appends: o.smtp.state.looks.length, rows: (await owedRows(o.db)).length };
  };

  it("Cloud: a letter with files its server refuses for size (LIMIT) is `missing`, `too_big`, after one APPEND", async () => {
    const o = await refusedCopy("LIMIT", true);
    expect({ status: o.res.status, sentCopy: o.res.sentCopy, reason: o.res.sentCopyReason, appends: o.appends, rows: o.rows })
      .toEqual({ status: "sent", sentCopy: "missing", reason: "too_big", appends: 1, rows: 0 });
    const full = await refusedCopy("OVERQUOTA", true);
    expect({ sentCopy: full.res.sentCopy, reason: full.res.sentCopyReason, appends: full.appends, rows: full.rows })
      .toEqual({ sentCopy: "pending", reason: "full", appends: 1, rows: 1 });
  });

  it("Cloud without files: a full mailbox keeps the row, a too-big copy drops it, LIMIT is a retried refusal", async () => {
    const full = await refusedCopy("OVERQUOTA", false);
    expect({ sentCopy: full.res.sentCopy, reason: full.res.sentCopyReason, appends: full.appends, rows: full.rows })
      .toEqual({ sentCopy: "pending", reason: "full", appends: 1, rows: 1 });
    const big = await refusedCopy("TOOBIG", false);
    expect({ sentCopy: big.res.sentCopy, reason: big.res.sentCopyReason, appends: big.appends, rows: big.rows })
      .toEqual({ sentCopy: "missing", reason: "too_big", appends: 1, rows: 0 });
    const limit = await refusedCopy("LIMIT", false);
    expect({ sentCopy: limit.res.sentCopy, reason: limit.res.sentCopyReason, appends: limit.appends, rows: limit.rows })
      .toEqual({ sentCopy: "pending", reason: "refused", appends: 4, rows: 1 });
  });

  /** Two uploads held in object storage until `expiresAt`, as the staging source answers for them. */
  const uploads = (expiresAt: Date) => {
    const files: Record<string, Buffer> = { "t-photo": randomBytes(300_000), "t-note": Buffer.from("plan\r\n") };
    const state = { fetches: 0, gone: new Set<string>(), unavailable: false, swapped: null as Buffer | null };
    const source: StagedAttachmentSource = {
      async declare(_account, ids) {
        return ids.filter((id) => files[id] && !state.gone.has(id)).map((id) => ({
          id, sizeBytes: files[id]!.length, expiresAt, filename: `${id}.bin`, contentType: "application/octet-stream",
        }));
      },
      async fetch(_account, ids) {
        state.fetches += 1;
        if (state.unavailable) throw new ServiceError("unavailable", 503, "an uploaded attachment could not be read. Try sending again.");
        if (ids.some((id) => state.gone.has(id))) throw new ServiceError("not_found", 404, "an uploaded attachment was not found");
        return ids.map((id) => ({
          filename: `${id}.bin`, contentType: "application/octet-stream",
          content: id === "t-photo" && state.swapped ? state.swapped : files[id]!,
        }));
      },
    };
    return { source, state, files };
  };
  const FILES_UNTIL = new Date(NOW.getTime() + 20 * HOUR);
  /** A letter whose two files are uploads, its first APPEND hung past the deadline. */
  const stagedSend = async (more: Record<string, unknown> = {}, input: Record<string, unknown> = {}) => {
    const up = uploads(FILES_UNTIL);
    const o = await owedSend(
      { keepOwedCopy: uploadBackedPolicy, stagedAttachments: up.source, copyTiming: { graceMs: 200, deadlineMs: 200, waitsMs: [0] }, ...more }, 0,
      { copyDiesOnFirst: false, appendHangs: "before", composes: true }, { stagedAttachmentIds: ["t-photo", "t-note"], ...input },
    );
    return { ...o, up, due: NOW.getTime() + 200 + SEND_COPY_OWED_SETTLE_MS };
  };

  it("Cloud can recover a Sent copy after the original uploads expire", async () => {
    const o = await stagedSend({ keepOwedCopy: OWED_COPY_CLOUD });
    o.reachable();
    const result = await serverPass(o, { now: () => new Date(FILES_UNTIL.getTime() + MIN) });
    expect(result.filed).toBe(1);
    expect(o.smtp.state.filed).toHaveLength(1);
    expect(o.smtp.state.filed[0]?.equals(o.smtp.state.raws[0]!)).toBe(true);
    expect(await owedRows(o.db)).toEqual([]);
  });

  it("the upload-backed policy keeps a copy without its files until the uploads expire", async () => {
    const o = await stagedSend();
    expect({ status: o.res.status, sentCopy: o.res.sentCopy, until: o.res.sentCopyUntil })
      .toEqual({ status: "sent", sentCopy: "pending", until: FILES_UNTIL.toISOString() });
    const rows = await owedRows(o.db);
    expect(rows).toHaveLength(1);
    const parts = JSON.parse(rows[0]!.stagedParts!) as { v: number; sha256: string; skeleton: string; parts: Array<{ ticket: string }> };
    const kept = Buffer.from(parts.skeleton, "base64");
    expect(kept.length, "the row keeps the letter, not its files").toBeLessThan(4_096);
    expect(kept.includes(Buffer.from(o.up.files["t-photo"]!.subarray(0, 57).toString("base64"))), "the photo is in the row").toBe(false);
    expect({ v: parts.v, sha256: parts.sha256, tickets: parts.parts.map((p) => p.ticket), until: rows[0]!.filesUntil?.getTime() }).toEqual({
      v: 1, sha256: createHash("sha256").update(o.smtp.state.raws[0]!).digest("hex"), tickets: ["t-photo", "t-note"], until: FILES_UNTIL.getTime(),
    });
    expect({ raw: rows[0]!.rawB64, next: rows[0]!.nextAttemptAt.getTime(), filesNext: rows[0]!.filesNextAttemptAt?.getTime() }, "what a build before 0183 reads")
      .toEqual({ raw: "", next: SEND_COPY_OWED_STAGED_NOT_DUE.getTime(), filesNext: o.due });
  });

  it("a build before mail 0183, which reads none of its columns, never files a copy kept without its files", async () => {
    const o = await stagedSend();
    o.reachable();
    // The row as such a build reads it: without `staged_parts`, `files_until` and `files_next_attempt_at`.
    await o.db.update(outboundSentCopies).set({ stagedParts: null, filesUntil: null, createdAt: NOW });
    for (const at of [o.due, FILES_UNTIL.getTime(), NOW.getTime() + SEND_COPY_OWED_HOLD_MS - MIN]) {
      expect(await serverPass(o, { now: () => new Date(at) }), "taken").toMatchObject({ claimed: 0, filed: 0, dropped: 0 });
    }
    expect(await serverPass(o, { now: () => new Date(NOW.getTime() + SEND_COPY_OWED_HOLD_MS + MIN) }), "given up past the hold")
      .toMatchObject({ dropped: 1, filed: 0, remaining: 0 });
    expect(o.smtp.state.filed, "a copy filed without its files").toEqual([]);
    // A row with no bytes and no files to splice is dropped, never filed as an empty message.
    const empty = await owedSend({ keepOwedCopy: OWED_COPY_SELF_HOST, copyOutlivesAnswer: true });
    await empty.db.update(outboundSentCopies).set({ rawB64: "" });
    empty.reachable();
    expect(await serverPass(empty)).toMatchObject({ dropped: 1, filed: 0, remaining: 0 });
    expect(empty.smtp.state.filed).toEqual([]);
  });

  it("the server's pass splices the uploads back and files the delivered bytes, looking in Sent first", async () => {
    const o = await stagedSend();
    o.reachable();
    const out = await serverPass(o, { stagedAttachments: o.up.source, now: () => new Date(o.due) });
    expect({ filed: out.filed, dropped: out.dropped, folder: o.smtp.sentFolder }).toEqual({ filed: 1, dropped: 0, folder: [o.res.providerMessageId] });
    expect(o.smtp.state.looks.at(-1), "it looks in Sent first").toBe(true);
    expect(o.smtp.state.filed.at(-1)!.equals(o.smtp.state.raws[0]!), "the filed copy is the delivered one, byte for byte").toBe(true);
    expect(await owedRows(o.db)).toEqual([]);
  });

  it("uploads gone or past their time drop the row; changed bytes append nothing; no storage leaves it", async () => {
    const late = await stagedSend();
    late.reachable();
    expect(await serverPass(late, { stagedAttachments: late.up.source, now: () => new Date(FILES_UNTIL.getTime() + 1) }))
      .toMatchObject({ dropped: 1, filed: 0, remaining: 0 });
    const gone = await stagedSend();
    gone.reachable();
    gone.up.state.gone.add("t-note");
    expect(await serverPass(gone, { stagedAttachments: gone.up.source, now: () => new Date(gone.due) })).toMatchObject({ dropped: 1, filed: 0 });
    const changed = await stagedSend();
    changed.reachable();
    changed.up.state.swapped = randomBytes(300_000);
    expect(await serverPass(changed, { stagedAttachments: changed.up.source, now: () => new Date(changed.due) })).toMatchObject({ dropped: 1, filed: 0 });
    for (const o of [late, gone, changed]) {
      expect({ appended: o.smtp.state.filed.length, rows: (await owedRows(o.db)).length }, "a copy without its files").toEqual({ appended: 0, rows: 0 });
    }
    const down = await stagedSend();
    down.reachable();
    down.up.state.unavailable = true;
    expect(await serverPass(down, { stagedAttachments: down.up.source, now: () => new Date(down.due) })).toMatchObject({ filed: 0, dropped: 0, failed: 0, deferred: 1 });
    const unwired = await stagedSend();
    unwired.reachable();
    expect(await serverPass(unwired, { now: () => new Date(unwired.due) })).toMatchObject({ filed: 0, dropped: 0, deferred: 1 });
    for (const o of [down, unwired]) {
      const [row] = await owedRows(o.db);
      expect({ appended: o.smtp.state.filed.length, attempts: ownAttempts(row!.attempts) }, "left for a later pass, no attempt spent")
        .toEqual({ appended: 0, attempts: 0 });
    }
  });

  it("a letter with an inline file beside its uploads keeps no row", async () => {
    const photo = { filename: "inline.jpg", contentType: "image/jpeg", content: Buffer.alloc(1024, 7) };
    const o = await stagedSend({}, { attachments: [photo] });
    expect({ sentCopy: o.res.sentCopy, until: o.res.sentCopyUntil, rows: (await owedRows(o.db)).length }).toEqual({ sentCopy: "pending", until: undefined, rows: 0 });
  });

  /** One more letter like {@link stagedSend}'s, in its world; under account B, on B's own mailbox, when `b`. */
  const stagedAgain = async (o: Awaited<ReturnType<typeof stagedSend>>, b = false) => {
    const [mb] = b ? await o.db.insert(mailboxes).values({ accountId: o.B, provider: "imap", address: "jon@lichtgrat.example" }).returning() : [];
    const mailboxId = mb?.id ?? o.mailboxId;
    const [d] = await o.db.insert(drafts).values({
      accountId: b ? o.B : o.A, mailboxId, subject: "Re: hi", body: "Thanks!", to: [{ name: null, address: "you@example.com" }], status: "draft",
    }).returning();
    const smtp = slowSmtp({ appendHangs: "before", composes: true });
    const res = await svc.send(b ? o.ctxB : o.ctx, d!.id, `owed-${randomUUID()}`, {
      openSendAdapter: smtp.factory, resolveStorageCap: cap, keepOwedCopy: uploadBackedPolicy, stagedAttachments: o.up.source,
      copyTiming: { graceMs: 200, deadlineMs: 200, waitsMs: [0] },
    }, { stagedAttachmentIds: ["t-photo", "t-note"] } as never);
    return { res, mailboxId };
  };
  /** The pass's transport, its APPEND of the copy `id` answered by `filing` instead. */
  const filingOf = (o: Awaited<ReturnType<typeof stagedSend>>, id: string, filing: () => Promise<never> | void): OpenSendAdapter =>
    async (mailboxId) => {
      const a = await o.smtp.factory(mailboxId);
      return {
        ...a,
        fileSentCopy: async (raw: Buffer, sent: string, look?: { look?: boolean }) => {
          if (sent === id) await filing();
          return a.fileSentCopy!(raw, sent, look);
        },
      };
    };

  it("copies with files take turns across accounts: one whose uploads cannot be read now is not taken first again", async () => {
    const o = await stagedSend();
    const b = await stagedAgain(o, true);
    expect(b.res.sentCopyUntil).toBe(FILES_UNTIL.toISOString());
    o.reachable();
    o.up.state.unavailable = true;
    const asked: string[] = [];
    const source: StagedAttachmentSource = {
      declare: async (accountId, ids) => { asked.push(accountId === o.A ? "A" : "B"); return o.up.source.declare(accountId, ids); },
      fetch: (accountId, ids, at) => o.up.source.fetch(accountId, ids, at),
    };
    const outs = [];
    for (let pass = 0, at = o.due; pass < 4; pass += 1, at += POKE_MS) {
      outs.push(await serverPass(o, { stagedAttachments: source, now: () => new Date(at) }));
    }
    expect(asked, "the same copy taken first again").toEqual(["A", "B", "A", "B"]);
    expect(outs.map((r) => ({ filed: r.filed, deferred: r.deferred }))).toEqual(Array(4).fill({ filed: 0, deferred: 1 }));
  });

  it("a slow copy with files defers no copy without files: those go first, on the pass's own deadline", async () => {
    const o = await stagedSend();
    const plain = await oweRow(o, 5, { due: o.due });
    o.reachable();
    let at = o.due;
    // Its upload takes twenty seconds of the pass.
    const open = filingOf(o, o.res.providerMessageId!, () => { at += 20_000; });
    const out = await serverPass(o, { openSendAdapter: open, stagedAttachments: o.up.source, now: () => new Date(at), budgetMs: 60_000 });
    expect({ filed: out.filed, deferred: out.deferred }).toEqual({ filed: 2, deferred: 0 });
    expect(o.smtp.sentFolder, "the copy without files waited behind the one with files").toEqual([plain, o.res.providerMessageId]);
  });

  it("a copy with files past its bound is charged for itself: its mailbox's other copies keep their time, on no ladder", async () => {
    const o = await stagedSend();
    const soon = await oweRow(o, 5, { due: o.due + 30_000 });
    o.reachable();
    const open = filingOf(o, o.res.providerMessageId!, () => new Promise<never>(() => undefined));
    const out = await serverPass(o, {
      openSendAdapter: open, stagedAttachments: o.up.source, now: () => new Date(o.due), budgetMs: 60_000, filesClock: { endMs: 300, leastMs: 300 },
    });
    expect({ filed: out.filed, failed: out.failed, onLadder: out.onLadder }).toEqual({ filed: 0, failed: 1, onLadder: 0 });
    const rows = await owedRows(o.db);
    const files = rows.find((r) => r.stagedParts !== null)!;
    const whole = rows.find((r) => r.stagedParts === null)!;
    expect({ own: ownAttempts(files.attempts), next: files.filesNextAttemptAt?.getTime() }).toEqual({ own: 1, next: o.due + SEND_COPY_OWED_WAITS_MS[0]! });
    expect({ next: whole.nextAttemptAt.getTime(), run: Math.floor(whole.attempts / SEND_COPY_OWED_MAILBOX_UNIT) % 100 }, "held by the copy with files")
      .toEqual({ next: o.due + 30_000, run: 0 });
    expect((await serverPass(o, { now: () => new Date(o.due + 30_000) })).filed).toBe(1);
    expect(o.smtp.sentFolder).toEqual([soon]);
  });

  it("a copy with files refused for its size is given up at once, as its request gives it up", async () => {
    const o = await stagedSend();
    o.reachable();
    const open = filingOf(o, o.res.providerMessageId!, () => { throw imapNo("TOOBIG"); });
    const out = await serverPass(o, { openSendAdapter: open, stagedAttachments: o.up.source, now: () => new Date(o.due) });
    expect({ gaveUp: out.gaveUp, failed: out.failed, rows: (await owedRows(o.db)).length }).toEqual({ gaveUp: 1, failed: 0, rows: 0 });
  });

  it.each([
    ["for its uploads' whole life: deleted when they expire, never given up before", Infinity],
    ["for nine hours: filed once, ten minutes at most after it has room", 9 * HOUR],
  ] as const)("Cloud: a copy with files whose mailbox is full spends no attempt and is asked every ten minutes %s", async (_label, fullFor) => {
    const o = await stagedSend();
    o.reachable();
    const lines: string[] = [];
    const log = createLogger({ service: "send", sink: (l) => { lines.push(l); } });
    const clock = { at: o.due };
    const roomAt = o.due + fullFor;
    const tries: number[] = [];
    const open = filingOf(o, o.res.providerMessageId!, () => {
      tries.push(clock.at);
      if (clock.at < roomAt) throw refusedWith("OVERQUOTA");
    });
    const seen = { gaveUp: 0, own: new Set<number>(), passes: 0, latest: 0 };
    for (let [row] = await owedRows(o.db); row !== undefined && seen.passes < 400; [row] = await owedRows(o.db)) {
      seen.own.add(ownAttempts(row.attempts));
      seen.latest = Math.max(seen.latest, row.filesNextAttemptAt!.getTime());
      clock.at = Math.max(clock.at, row.filesNextAttemptAt!.getTime());
      seen.passes += 1;
      seen.gaveUp += (await serverPass(o, { openSendAdapter: open, stagedAttachments: o.up.source, now: () => new Date(clock.at), budgetMs: 60_000, log })).gaveUp;
    }
    const longest = Math.max(...tries.slice(1).map((t, i) => t - tries[i]!)) / MIN;
    const said = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect({ gaveUp: seen.gaveUp, own: [...seen.own], longest, charged: said.filter((l) => l.event === "send_sent_copy_owed_failed").length })
      .toEqual({ gaveUp: 0, own: [0], longest: 10, charged: 0 });
    if (fullFor === Infinity) {
      expect({ tries: tries.length > SEND_COPY_OWED_MAX_ATTEMPTS, folder: o.smtp.sentFolder.length }).toEqual({ tries: true, folder: 0 });
      expect((FILES_UNTIL.getTime() - tries.at(-1)!) / MIN, "minutes from its last try to its uploads' end").toBeLessThanOrEqual(10);
      expect(seen.latest, "a next try past its uploads").toBeLessThanOrEqual(FILES_UNTIL.getTime());
      expect(said.filter((l) => l.event === "send_sent_copy_missing")).toMatchObject([{ reason: "files_expired" }]);
    } else {
      expect(o.smtp.sentFolder, "in Sent once").toEqual([o.res.providerMessageId]);
      expect((tries.at(-1)! - roomAt) / MIN, "minutes from room to the copy in Sent").toBeLessThanOrEqual(10);
    }
  });

  it.each([
    // The mailbox's refusal: none of its attempts, the next try ten minutes on.
    ["NO [OVERQUOTA]", () => refusedWith("OVERQUOTA"), { gaveUp: 0, own: 0, wait: 10 }],
    // Its size: given up at once, as its request gives it up.
    ["NO [TOOBIG]", () => imapNo("TOOBIG"), { gaveUp: 1 }],
    ["NO [LIMIT]", () => imapNo("LIMIT"), { gaveUp: 1 }],
    // Any other refusal is its own: its first attempt, and its own first wait.
    ["NO [PARSE]", () => refusedWith("PARSE"), { gaveUp: 0, own: 1, wait: 1 }],
    ["a NO without a code", refusedNo, { gaveUp: 0, own: 1, wait: 1 }],
  ] as const)("a copy with files refused %s after three refusals for a full mailbox", async (_label, refusal, fate) => {
    const o = await stagedSend();
    o.reachable();
    let at = o.due;
    let refusals = 0;
    const open = filingOf(o, o.res.providerMessageId!, () => { refusals += 1; throw refusals > 3 ? refusal() : refusedWith("OVERQUOTA"); });
    const pass = () => serverPass(o, { openSendAdapter: open, stagedAttachments: o.up.source, now: () => new Date(at), budgetMs: 60_000 });
    for (let n = 0; n < 3; n += 1) {
      await pass();
      at = (await owedRows(o.db))[0]!.filesNextAttemptAt!.getTime();
    }
    const out = await pass();
    const [row] = await owedRows(o.db);
    expect({ gaveUp: out.gaveUp, ...(row ? { own: ownAttempts(row.attempts), wait: (row.filesNextAttemptAt!.getTime() - at) / MIN } : {}) })
      .toEqual(fate);
  });

  it("Cloud: a full mailbox's copies with files wait as one: asked once in ten minutes, another account's copy filed at its time", async () => {
    const o = await stagedSend();
    o.reachable();
    for (let i = 1; i < 12; i += 1) await stagedAgain(o);
    const b = await stagedAgain(o, true);
    const bDue = o.due + HOUR;
    await o.db.update(outboundSentCopies).set({ filesNextAttemptAt: new Date(bDue) }).where(eq(outboundSentCopies.mailboxId, b.mailboxId));
    const clock = { at: o.due };
    const asked: Array<{ at: number; id: string }> = [];
    const open: OpenSendAdapter = async (mailboxId) => {
      const a = await o.smtp.factory(mailboxId);
      return {
        ...a,
        fileSentCopy: async (raw: Buffer, sent: string, look?: { look?: boolean }) => {
          if (mailboxId !== o.mailboxId) return a.fileSentCopy!(raw, sent, look);
          asked.push({ at: clock.at, id: sent });
          throw refusedWith("OVERQUOTA");
        },
      };
    };
    let filedAt = Infinity;
    for (; filedAt === Infinity && clock.at < bDue + 2 * HOUR; clock.at += POKE_MS) {
      await serverPass(o, { openSendAdapter: open, stagedAttachments: o.up.source, now: () => new Date(clock.at), budgetMs: 60_000 });
      if (o.smtp.sentFolder.includes(b.res.providerMessageId!)) filedAt = clock.at;
    }
    expect((filedAt - bDue) / MIN, "minutes from its time to the other account's copy in Sent").toBeLessThan(POKE_MS / MIN);
    const gaps = asked.slice(1).map((t, i) => (t.at - asked[i]!.at) / MIN);
    expect(Math.min(...gaps), "minutes between two asks of the full mailbox").toBeGreaterThanOrEqual(10);
    expect(new Set(asked.map((t) => t.id)).size, "each ask a copy not asked before").toBe(Math.min(asked.length, 12));
    const left = (await owedRows(o.db)).filter((r) => r.mailboxId === o.mailboxId);
    expect({ left: left.length, own: [...new Set(left.map((r) => ownAttempts(r.attempts)))] }).toEqual({ left: 12, own: [0] });
  });

  it("Cloud: copies with files go one per mailbox and pass: another account's copy is not held behind them", async () => {
    const o = await stagedSend();
    o.reachable();
    const mine = [o.res.providerMessageId!];
    for (let i = 1; i < 3; i += 1) mine.push((await stagedAgain(o)).res.providerMessageId!);
    const b = await stagedAgain(o, true);
    const passes: string[][] = [];
    for (let n = 0, at = o.due; n < 3; n += 1, at += POKE_MS) {
      const before = o.smtp.sentFolder.length;
      await serverPass(o, { stagedAttachments: o.up.source, now: () => new Date(at), budgetMs: 60_000 });
      passes.push(o.smtp.sentFolder.slice(before));
    }
    expect(passes).toEqual([[mine[0], b.res.providerMessageId], [mine[1]], [mine[2]]]);
  });

  it("Cloud: a full mailbox's other copies with files wait its ten minutes too, none past its uploads or before its own wait", async () => {
    const o = await stagedSend();
    o.reachable();
    const [soon, later, due] = [await stagedAgain(o), await stagedAgain(o), await stagedAgain(o)];
    const other = await stagedAgain(o, true);
    const whole = await oweRow(o, 5, { due: o.due + 30 * MIN });
    const sendOf = async (id: string) =>
      (await o.db.select({ id: outboundSends.id }).from(outboundSends).where(eq(outboundSends.providerMessageId, id)))[0]!.id;
    // Its uploads go five minutes after the refusal; its own wait ends an hour on.
    await o.db.update(outboundSentCopies).set({ filesUntil: new Date(o.due + 5 * MIN) })
      .where(eq(outboundSentCopies.sendId, await sendOf(soon.res.providerMessageId!)));
    await o.db.update(outboundSentCopies).set({ filesNextAttemptAt: new Date(o.due + HOUR) })
      .where(eq(outboundSentCopies.sendId, await sendOf(later.res.providerMessageId!)));
    const open = filingOf(o, o.res.providerMessageId!, () => { throw refusedWith("OVERQUOTA"); });
    await serverPass(o, { openSendAdapter: open, stagedAttachments: o.up.source, now: () => new Date(o.due), budgetMs: 60_000 });
    const rows = new Map((await owedRows(o.db)).map((r) => [r.sendId, r]));
    const wait = async (id: string) => {
      const r = rows.get(await sendOf(id));
      return r === undefined ? "filed" : ((r.filesNextAttemptAt ?? r.nextAttemptAt).getTime() - o.due) / MIN;
    };
    expect({
      refused: await wait(o.res.providerMessageId!), soon: await wait(soon.res.providerMessageId!),
      later: await wait(later.res.providerMessageId!), due: await wait(due.res.providerMessageId!),
      whole: await wait(whole), other: await wait(other.res.providerMessageId!),
    }).toEqual({ refused: 10, soon: 5, later: 60, due: 10, whole: 30, other: "filed" });
  });

  it("an unavailable server and a dead connection are still tried again", async () => {
    const busy = await refusedCopy("UNAVAILABLE", true);
    expect({ sentCopy: busy.res.sentCopy, reason: busy.res.sentCopyReason, appends: busy.appends, rows: busy.rows })
      .toEqual({ sentCopy: "pending", reason: "unreachable", appends: 4, rows: 1 });
    const dead = await refusedCopy(() => Object.assign(new Error("Connection not available"), { code: "NoConnection" }), true);
    expect({ sentCopy: dead.res.sentCopy, reason: dead.res.sentCopyReason, appends: dead.appends, rows: dead.rows })
      .toEqual({ sentCopy: "pending", reason: "unreachable", appends: 4, rows: 1 });
  });

  it("the failed APPEND log names the server's answer by its code and the copy's size", async () => {
    const lines: string[] = [];
    const log = createLogger({ service: "send", sink: (l) => { lines.push(l); } });
    const o = await refusedCopy("LIMIT", true, log);
    const missing = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.event === "send_sent_copy_missing");
    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatchObject({ kind: "too_big", state: "NO", detail: "LIMIT", attempts: 1, errorClass: "Error", errorCode: null });
    expect(missing[0]!.bytes).toBe(o.smtp.state.raws[0]!.length);
    expect(missing[0]!.droppedFields).toBeUndefined();
    expect(lines.join("\n")).not.toMatch(/maximum size|Command failed/);
    lines.length = 0;
    await refusedCopy(() => Object.assign(imapNo("LIMIT"), { serverResponseCode: "LIMIT mila@lichtgrat.example" }), true, log);
    const forged = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.event === "send_sent_copy_owed");
    expect(forged).toMatchObject({ kind: "refused", state: "NO" });
    expect(forged!.detail, "a code outside the known set is not logged").toBeUndefined();
    expect(lines.join("\n")).not.toContain("mila@");
  });

  it.each([
    [{ responseStatus: "NO", serverResponseCode: "TOOBIG" }, false, "too_big"],
    [{ serverResponseCode: "APPENDLIMIT" }, false, "too_big"],
    [{ responseStatus: "NO", serverResponseCode: "LIMIT" }, true, "too_big"],
    [{ responseStatus: "NO", serverResponseCode: "LIMIT" }, false, "refused"],
    [{ responseStatus: "NO", serverResponseCode: "OVERQUOTA" }, false, "full"],
    [{ responseStatus: "BAD" }, true, "refused"],
    [{ responseStatus: "NO", serverResponseCode: "INUSE" }, true, "unreachable"],
    [{ code: "ECONNREFUSED" }, true, "unreachable"],
    [{ code: "EIMAPBOUND", bound: "size" }, true, "unreachable"],
    [{ code: "ERR_TLS_CERT_ALTNAME_INVALID" }, true, "refused"],
    [{ authenticationFailed: true }, true, "refused"],
    [{ code: "ENOENT" }, true, null],
  ] as const)("sentCopyRefusalOf(%j, files %s) is %s", (shape, files, reason) => {
    expect(sentCopyRefusalOf(Object.assign(new Error("x"), shape), files)).toBe(reason);
  });

  it("the server's pass drops past the hold or on a disabled mailbox, and dials no `error`, stamped, parked or unsent row", async () => {
    const policy = { keepOwedCopy: OWED_COPY_SELF_HOST, copyOutlivesAnswer: true };
    const old = await owedSend(policy);
    await old.db.update(outboundSentCopies).set({ createdAt: new Date(NOW.getTime() - SEND_COPY_OWED_HOLD_MS - 1) });
    const disabled = await owedSend(policy);
    await disabled.db.update(mailboxes).set({ status: "disabled" });
    for (const o of [old, disabled]) {
      o.reachable();
      expect(await serverPass(o)).toMatchObject({ dropped: 1, filed: 0, remaining: 0 });
      expect({ dials: o.smtp.state.dials, folder: o.smtp.sentFolder }).toEqual({ dials: 2, folder: [] });
    }
    const failing = await owedSend(policy);
    await failing.db.update(mailboxes).set({ status: "error" });
    const stamped = await owedSend(policy);
    await stamped.db.update(mailboxes).set({ erasedAt: NOW });
    for (const o of [failing, stamped]) {
      o.reachable();
      expect(await serverPass(o)).toMatchObject({ claimed: 0, dropped: 0, remaining: 1 });
      expect(o.smtp.state.dials).toBe(2);
    }
    const parked = await owedSend(policy);
    parked.reachable();
    expect(await serverPass(parked, { accountEligible: async () => false })).toMatchObject({ claimed: 1, deferred: 1, filed: 0 });
    expect({ dials: parked.smtp.state.dials, due: (await owedRows(parked.db))[0]!.nextAttemptAt.getTime() })
      .toEqual({ dials: 2, due: NOW.getTime() + SEND_COPY_OWED_DEFER_MS });
    const unsent = await owedSend(policy);
    unsent.reachable();
    await unsent.db.update(outboundSends).set({ status: "unverified" }).where(eq(outboundSends.draftId, unsent.draftId));
    expect(await serverPass(unsent)).toMatchObject({ claimed: 1, dropped: 1, filed: 0, remaining: 0 });
    expect({ dials: unsent.smtp.state.dials, folder: unsent.smtp.sentFolder }).toEqual({ dials: 2, folder: [] });
  });

  it("the server's pass gives a copy the server refuses for itself (PARSE) up at its eighth refusal, its own wait between", async () => {
    const o = await owedSend({ keepOwedCopy: OWED_COPY_SELF_HOST, copyOutlivesAnswer: true });
    let clock = NOW.getTime();
    let files = 0;
    const unparsed: OpenSendAdapter = async () => ({
      async send() { throw new Error("never"); },
      async fileSentCopy() { files += 1; throw refusedWith("PARSE"); },
      async messageInSent() { return false; },
      async close() { /* nothing held */ },
    });
    const pass = () => serverPass(o, { openSendAdapter: unparsed, now: () => new Date(clock) });
    for (let n = 1; n < SEND_COPY_OWED_MAX_ATTEMPTS; n += 1) {
      expect(await pass()).toMatchObject({ claimed: 1, failed: 1 });
      const next = (await owedRows(o.db))[0]!.nextAttemptAt.getTime();
      expect(next - clock, `its own wait after refusal ${n}`).toBe(SEND_COPY_OWED_WAITS_MS[Math.min(n, SEND_COPY_OWED_WAITS_MS.length) - 1]);
      clock = next;
    }
    expect(await pass()).toMatchObject({ gaveUp: 1, remaining: 0 });
    expect(files).toBe(SEND_COPY_OWED_MAX_ATTEMPTS);
  });

  it.each([["TOOBIG", false], ["APPENDLIMIT", false], ["LIMIT", true]] as const)(
    "the server's pass gives a copy refused for its size (%s, carrying a file: %s) up at its first refusal, logged too_big",
    async (code, file) => {
      const w = await setup();
      await oweRow(w, 0, { file, attempts: 3 });
      const lines: string[] = [];
      const log = createLogger({ service: "send", sink: (l) => { lines.push(l); } });
      let files = 0;
      const open: OpenSendAdapter = async () => ({
        async send() { throw new Error("never"); },
        async fileSentCopy() { files += 1; throw refusedWith(code); },
        async messageInSent() { return false; },
        async close() { /* nothing held */ },
      });
      const r = await runOwedSentCopyPass(bindDb(w.db, { account: null }), { openSendAdapter: open, resolveStorageCap: cap, sends: new SendService(), now: () => NOW, log });
      expect({ gaveUp: r.gaveUp, onLadder: r.onLadder, files, owed: (await owedRows(w.db)).length }).toEqual({ gaveUp: 1, onLadder: 0, files: 1, owed: 0 });
      const missing = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.event === "send_sent_copy_missing");
      expect(missing).toMatchObject([{ kind: "too_big", attempts: 4 }]);
    },
  );

  it("a copy without files refused 'NO [LIMIT]' is no size verdict: it is not given up at once", async () => {
    const w = await setup();
    await oweRow(w, 0);
    await oweRow(w, 1);
    const open: OpenSendAdapter = async () => ({
      async send() { throw new Error("never"); },
      async fileSentCopy() { throw refusedWith("LIMIT"); },
      async messageInSent() { return false; },
      async close() { /* nothing held */ },
    });
    const r = await runOwedSentCopyPass(bindDb(w.db, { account: null }), { openSendAdapter: open, resolveStorageCap: cap, sends: new SendService(), now: () => NOW });
    expect({ gaveUp: r.gaveUp, owed: (await owedRows(w.db)).map((row) => ownAttempts(row.attempts)) }).toEqual({ gaveUp: 0, owed: [0, 0] });
  });

  it.each([
    ["refuses it", [1, 10, 60, 360, 1440, 1440, 1440, 1440, 1440, 1440], refusedNo],
    ["is full", [1, 10, 10, 10, 10, 10, 10, 10, 10, 10], () => refusedWith("OVERQUOTA")],
    // A long full spell keeps its run at the ten-minute step: one other refusal then waits the next step, not a day.
    ["is full but once refuses it", [1, 10, 10, 10, 60, 10, 10, 10, 10, 10], (n: number) => (n === 5 ? refusedNo() : refusedWith("OVERQUOTA"))],
  ] as const)("a lone copy whose mailbox %s spends none of its attempts: it waits %j minutes", async (_label, minutes, refusal) => {
    const o = await owedSend({ keepOwedCopy: OWED_COPY_SELF_HOST, copyOutlivesAnswer: true });
    let clock = NOW.getTime();
    let files = 0;
    const refusing: OpenSendAdapter = async () => ({
      async send() { throw new Error("never"); },
      async fileSentCopy() { files += 1; throw refusal(files); },
      async messageInSent() { return false; },
      async close() { /* nothing held */ },
    });
    const waits: number[] = [];
    for (let n = 0; n < 10; n += 1) {
      expect(await serverPass(o, { openSendAdapter: refusing, now: () => new Date(clock) })).toMatchObject({ claimed: 1, failed: 1, gaveUp: 0 });
      const next = (await owedRows(o.db))[0]!.nextAttemptAt.getTime();
      waits.push((next - clock) / MIN);
      clock = next;
    }
    expect(waits, "minutes until the next try").toEqual(minutes);
    expect({ files, owed: (await owedRows(o.db)).map((r) => ownAttempts(r.attempts)) }, "ten refusals and the copy is still owed")
      .toEqual({ files: 10, owed: [0] });
  });

  it("self-host: six letters into a full mailbox, a pass every minute: once it has room every copy is in Sent within eleven minutes", async () => {
    const w = await setup();
    const clock = { at: NOW.getTime() };
    const ctx: ServiceContext = { ...w.ctx, now: () => new Date(clock.at) };
    const roomAt = NOW.getTime() + 3 * HOUR;
    const filedAt = new Map<string, number>();
    const mail: OpenSendAdapter = async () => ({
      async send(msg: OutboundMessage, opts?: SendOptions) {
        const raw = Buffer.from(`Message-ID: ${msg.messageId!}\r\nSubject: ${msg.subject}\r\n\r\n${msg.text}\r\n`);
        return opts?.copy === "caller" ? { providerMessageId: msg.messageId!, unfiledCopy: raw } : { providerMessageId: msg.messageId! };
      },
      async fileSentCopy(_raw: Buffer, id: string) {
        if (clock.at < roomAt) throw refusedWith("OVERQUOTA");
        filedAt.set(id, clock.at);
        return null;
      },
      async messageInSent(id: string) { return filedAt.has(id); },
      async close() { /* nothing held */ },
    });
    const letters: string[] = [];
    for (let minute = 0; clock.at < roomAt + HOUR && filedAt.size < 6; minute += 1) {
      clock.at = NOW.getTime() + minute * MIN;
      if (minute % 10 === 0 && letters.length < 6) {
        const res = await svc.send(ctx, await w.newDraft("draft", { body: `Letter ${minute}` }), `full-${minute}`, {
          openSendAdapter: mail, resolveStorageCap: cap, keepOwedCopy: OWED_COPY_SELF_HOST, copyOutlivesAnswer: true,
          copyTiming: { graceMs: 2_000, deadlineMs: 2_000, waitsMs: [0] },
        });
        expect({ copy: res.sentCopy, reason: res.sentCopyReason }).toEqual({ copy: "pending", reason: "full" });
        letters.push(res.providerMessageId!);
      }
      await runOwedSentCopyPass(bindDb(w.db, { account: null }), { openSendAdapter: mail, resolveStorageCap: cap, sends: new SendService(), now: () => new Date(clock.at) });
    }
    expect([...filedAt.keys()].sort(), "each letter's copy in Sent").toEqual([...letters].sort());
    expect((Math.max(...filedAt.values()) - roomAt) / MIN, "minutes from room to the last copy in Sent").toBeLessThanOrEqual(11);
    expect(await owedRows(w.db), "still owed").toEqual([]);
  });

  it.each([["its dial refused once", "dial"], ["one APPEND answered 'NO [UNAVAILABLE]'", "append"]] as const)(
    "self-host, a pass a minute: full for 70 minutes, then %s, then room: each copy is in Sent within an hour and a pass",
    async (_label, glitch) => {
      const w = await setup();
      const ids = [await oweRow(w, 0), await oweRow(w, 1), await oweRow(w, 2)];
      const clock = { at: NOW.getTime() };
      const state = { full: true, glitch: false };
      const filedAt = new Map<string, number>();
      const open: OpenSendAdapter = async () => {
        if (state.glitch && glitch === "dial") throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
        return {
          async send() { throw new Error("never"); },
          async fileSentCopy(_raw: Buffer, id: string) {
            if (state.glitch || state.full) throw refusedWith(state.glitch ? "UNAVAILABLE" : "OVERQUOTA");
            filedAt.set(id, clock.at);
            return null;
          },
          async messageInSent(id: string) { return filedAt.has(id); },
          async close() { /* nothing held */ },
        };
      };
      const pass = () => runOwedSentCopyPass(bindDb(w.db, { account: null }), { openSendAdapter: open, resolveStorageCap: cap, sends: new SendService(), now: () => new Date(clock.at) });
      const waits = async (): Promise<number[]> => (await owedRows(w.db)).map((r) => (r.nextAttemptAt.getTime() - clock.at) / MIN);
      const whileFull: number[] = [];
      for (; clock.at <= NOW.getTime() + 70 * MIN; clock.at += MIN) if ((await pass()).claimed > 0) whileFull.push(...await waits());
      expect(Math.max(...whileFull), "minutes a full mailbox waits").toBe(10);
      state.glitch = true;
      while ((await pass()).claimed === 0 && clock.at < NOW.getTime() + 90 * MIN) clock.at += MIN;
      expect(await waits(), "minutes after the one other failure").toEqual([60, 60, 60]);
      Object.assign(state, { glitch: false, full: false });
      const roomAt = clock.at + MIN;
      for (clock.at = roomAt; filedAt.size < 3 && clock.at <= roomAt + 2 * HOUR; clock.at += MIN) await pass();
      expect([...filedAt.keys()].sort(), "each copy in Sent").toEqual([...ids].sort());
      expect((Math.max(...filedAt.values()) - roomAt) / MIN, "minutes from room to the last copy in Sent").toBeLessThanOrEqual(61);
    },
  );

  it.each([["its APPEND"], ["its dial"]] as const)(
    "a mailbox refusing %s backs off as one: another account's copy waits one poke, and the mailbox is dialled 4 times in 2 hours",
    async (refused) => {
      const w = await setup();
      const [mbB] = await w.db.insert(mailboxes).values({ accountId: w.B, provider: "imap", address: "jon@lichtgrat.example" }).returning();
      const owe = async (ctx: ServiceContext, mailboxId: string) => {
        const [d] = await w.db.insert(drafts).values({
          accountId: ctx.accountId, mailboxId, subject: "Re: hi", body: `Thanks ${randomUUID()}`, to: [{ name: null, address: "you@example.com" }], status: "draft",
        }).returning();
        const smtp = slowSmtp({ copyDiesOnFirst: true, reopenUnreachable: true });
        const res = await svc.send(ctx, d!.id, `owed-${randomUUID()}`, {
          openSendAdapter: smtp.factory, resolveStorageCap: cap, keepOwedCopy: OWED_COPY_SELF_HOST, copyOutlivesAnswer: true,
          copyTiming: { graceMs: 0, deadlineMs: 0, waitsMs: [0] },
        });
        expect(res.sentCopy).toBe("pending");
      };
      for (let i = 0; i < 9; i += 1) await owe(w.ctx, w.mailboxId);
      await owe(w.ctxB, mbB!.id);
      const seen = { dials: 0, appends: 0, filedB: 0 };
      const open: OpenSendAdapter = async (mailboxId) => {
        const refusing = mailboxId === w.mailboxId;
        if (refusing) seen.dials += 1;
        if (refusing && refused === "its dial") throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
        return {
          async send() { throw new Error("never"); },
          async fileSentCopy(raw: Buffer) {
            if (refusing) { seen.appends += 1; throw new Error("NO [OVERQUOTA] mailbox full"); }
            seen.filedB += 1;
            return { locator: { folder: "Sent", ref: "9:1" }, raw };
          },
          async messageInSent() { return false; },
          async close() { /* nothing held */ },
        };
      };
      let clock = NOW.getTime();
      const poke = () => runOwedSentCopyPass(bindDb(w.db, { account: null }), { openSendAdapter: open, resolveStorageCap: cap, sends: new SendService(), now: () => new Date(clock) });
      await poke();
      clock += POKE_MS;
      await poke();
      expect(seen.filedB, "the other account's copy is filed at the next poke").toBe(1);
      for (let i = 2; i < 24; i += 1) { clock += POKE_MS; await poke(); }
      expect(seen.dials, "two hours of pokes: the ladder's first four steps").toBeLessThanOrEqual(4);
      expect((await owedRows(w.db)).filter((r) => r.seq === 0), "the refused copies are still owed").toHaveLength(9);
    },
  );

  it.each([
    [12, "refusing", 1, 4, refusedNo], [40, "refusing", 1, 4, refusedNo], [80, "refusing", 1, 4, refusedNo],
    // Asked again within ten minutes: every other poke of the two hours.
    [12, "full", 12, 13, () => refusedWith("OVERQUOTA")], [80, "full", 12, 13, () => refusedWith("OVERQUOTA")],
  ] as const)("%i owed copies of a %s mailbox hold no other account's copy: it is filed at the next poke, the mailbox dialled %i to %i times in 2 hours", async (count, _label, least, most, refusal) => {
    const w = await setup();
    const [mbB] = await w.db.insert(mailboxes).values({ accountId: w.B, provider: "imap", address: "jon@lichtgrat.example" }).returning();
    for (let i = 0; i < count; i += 1) await oweRow(w, i);
    await oweRow(w, count, { accountId: w.B, mailboxId: mbB!.id });
    const seen = { dialsA: 0, filedBAtPoke: 0 };
    let poke = 0;
    const open: OpenSendAdapter = async (mailboxId) => {
      const refusing = mailboxId === w.mailboxId;
      if (refusing) seen.dialsA += 1;
      return {
        async send() { throw new Error("never"); },
        async fileSentCopy() {
          if (refusing) throw refusal();
          seen.filedBAtPoke = poke;
          return null;
        },
        async messageInSent() { return false; },
        async close() { /* nothing held */ },
      };
    };
    for (poke = 1; poke <= 24; poke += 1) {
      await runOwedSentCopyPass(bindDb(w.db, { account: null }), {
        openSendAdapter: open, resolveStorageCap: cap, sends: new SendService(), now: () => new Date(NOW.getTime() + (poke - 1) * POKE_MS),
      });
    }
    expect(seen.filedBAtPoke, "the poke that filed the other account's copy").toBe(2);
    expect(seen.dialsA, "two hours of pokes").toBeGreaterThanOrEqual(least);
    expect(seen.dialsA, "two hours of pokes").toBeLessThanOrEqual(most);
    expect((await owedRows(w.db)).filter((r) => r.seq === 0).map((r) => ownAttempts(r.attempts)), "the refused copies are all still owed, no attempt spent")
      .toEqual(Array(count).fill(0));
  });

  it.each([[1, "PARSE", SEND_COPY_OWED_MAX_ATTEMPTS], [3, "PARSE", SEND_COPY_OWED_MAX_ATTEMPTS], [1, "TOOBIG", 1], [3, "TOOBIG", 1]] as const)(
    "%i copies the server refuses for themselves (%s) hold no other copy: the rest are filed at the first poke, each refused one given up after %i tries",
    async (refused, code, tried) => {
      const w = await setup();
      const ids: string[] = [];
      for (let i = 0; i < refused + 4; i += 1) ids.push(await oweRow(w, i));
      const clock = { at: NOW.getTime() };
      const filedAt = new Map<string, number>();
      const tries = new Map<string, number>();
      const open: OpenSendAdapter = async () => ({
        async send() { throw new Error("never"); },
        async fileSentCopy(_raw: Buffer, id: string) {
          if (ids.indexOf(id) < refused) {
            tries.set(id, (tries.get(id) ?? 0) + 1);
            throw refusedWith(code);
          }
          filedAt.set(id, clock.at);
          return null;
        },
        async messageInSent() { return false; },
        async close() { /* nothing held */ },
      });
      const sum = await pokeUntilFiled(w, open, clock);
      expect(ids.slice(refused).map((id) => filedAt.get(id)), "filed at the first poke").toEqual(ids.slice(refused).map(() => NOW.getTime()));
      expect(ids.slice(0, refused).map((id) => tries.get(id)), "tries of each refused copy").toEqual(ids.slice(0, refused).map(() => tried));
      expect({ gaveUp: sum.gaveUp, dropped: sum.dropped }).toEqual({ gaveUp: refused, dropped: 0 });
    },
  );

  it.each([8, 10])(
    "%i copies refused for a reason the server does not name, older than 4 healthy ones: the probe tries the newest first and the 4 are in Sent within the hour",
    async (poisons) => {
      const w = await setup();
      const ids: string[] = [];
      for (let i = 0; i < poisons + 4; i += 1) ids.push(await oweRow(w, i));
      const clock = { at: NOW.getTime() };
      const filedAt = new Map<string, number>();
      const open: OpenSendAdapter = async () => ({
        async send() { throw new Error("never"); },
        async fileSentCopy(_raw: Buffer, id: string) {
          if (ids.indexOf(id) < poisons) throw refusedWith("OVERQUOTA");
          filedAt.set(id, clock.at);
          return null;
        },
        async messageInSent() { return false; },
        async close() { /* nothing held */ },
      });
      await pokeUntilFiled(w, open, clock, {}, { until: NOW.getTime() + 2 * HOUR });
      const after = ids.slice(poisons).map((id) => (filedAt.get(id) ?? Infinity) - NOW.getTime());
      expect(Math.max(...after) / MIN, "minutes until the last healthy copy is in Sent").toBeLessThan(60);
    },
  );

  it.each([["says so", true], ["cannot say so", false]] as const)(
    "a refusal that ends a connection that %s: the probe dials once more, and the 4 healthy copies are filed at the first poke",
    async (_label, saysSo) => {
      const w = await setup();
      const ids: string[] = [];
      for (let i = 0; i < 5; i += 1) ids.push(await oweRow(w, i));
      const seen = { dials: 0, filed: 0 };
      const open: OpenSendAdapter = async () => {
        seen.dials += 1;
        let alive = true;
        return {
          async send() { throw new Error("never"); },
          async fileSentCopy(_raw: Buffer, id: string) {
            if (!alive) throw Object.assign(new Error("Connection not available"), { code: "NoConnection" });
            // The oldest copy is refused, and the server hangs up after saying so.
            if (id === ids[0]) { alive = false; throw refusedWith("LIMIT"); }
            seen.filed += 1;
            return null;
          },
          async messageInSent() { return false; },
          async close() { alive = false; },
          ...(saysSo ? { isLive: () => alive } : {}),
        };
      };
      const r = await runOwedSentCopyPass(bindDb(w.db, { account: null }), { openSendAdapter: open, resolveStorageCap: cap, sends: new SendService(), now: () => NOW });
      expect({ filed: r.filed, dials: seen.dials, onLadder: r.onLadder }).toEqual({ filed: 4, dials: 2, onLadder: 0 });
    },
  );

  it("a mailbox refusing every copy for thirty hours backs off as one: 5 dials in its first day, no attempt spent, then each copy filed", async () => {
    const w = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 9; i += 1) ids.push(await oweRow(w, i));
    const clock = { at: NOW.getTime() };
    const seen = { dialsFirstDay: 0, filed: [] as string[] };
    const open: OpenSendAdapter = async () => {
      if (clock.at < NOW.getTime() + 24 * HOUR) seen.dialsFirstDay += 1;
      return {
        async send() { throw new Error("never"); },
        async fileSentCopy(_raw: Buffer, id: string) {
          if (clock.at < NOW.getTime() + 30 * HOUR) throw new Error("NO [OVERQUOTA] mailbox full");
          seen.filed.push(id);
          return null;
        },
        async messageInSent() { return false; },
        async close() { /* nothing held */ },
      };
    };
    const sum = await pokeUntilFiled(w, open, clock);
    expect(seen.dialsFirstDay, "the mailbox's ladder, not each copy's").toBeLessThanOrEqual(5);
    expect({ filed: seen.filed.sort(), gaveUp: sum.gaveUp, dropped: sum.dropped }).toEqual({ filed: [...ids].sort(), gaveUp: 0, dropped: 0 });
  });

  it("on Cloud, a whole-mailbox refusal answered 11 s into the pass: the same 5 dials its first day, no attempt spent, each copy filed after", async () => {
    const w = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 9; i += 1) ids.push(await oweRow(w, i));
    const clock = { at: NOW.getTime() };
    const seen = { dialsFirstDay: 0, filed: [] as string[] };
    const open: OpenSendAdapter = async () => {
      if (clock.at < NOW.getTime() + 24 * HOUR) seen.dialsFirstDay += 1;
      return {
        async send() { throw new Error("never"); },
        async fileSentCopy(_raw: Buffer, id: string) {
          // Answered past the pass's dial deadline: no other copy can be started to tell whose it is.
          if (clock.at < NOW.getTime() + 30 * HOUR) { clock.at += 11_000; throw refusedNo(); }
          seen.filed.push(id);
          return null;
        },
        async messageInSent() { return false; },
        async close() { /* nothing held */ },
      };
    };
    const sum = await pokeUntilFiled(w, open, clock, { budgetMs: 60_000 });
    expect(seen.dialsFirstDay, "the mailbox's ladder, not each copy's").toBeLessThanOrEqual(5);
    expect({ filed: seen.filed.sort(), gaveUp: sum.gaveUp, dropped: sum.dropped }).toEqual({ filed: [...ids].sort(), gaveUp: 0, dropped: 0 });
  });

  it("on Cloud, a full mailbox answering 11 s into the pass: no attempt spent, and once it has room each copy is in Sent within ten minutes and a poke", async () => {
    const w = await setup();
    const ids: string[] = [];
    // As many as one pass takes.
    for (let i = 0; i < 8; i += 1) ids.push(await oweRow(w, i));
    const clock = { at: NOW.getTime() };
    const roomAt = NOW.getTime() + 30 * HOUR;
    const filedAt = new Map<string, number>();
    const open: OpenSendAdapter = async () => ({
      async send() { throw new Error("never"); },
      async fileSentCopy(_raw: Buffer, id: string) {
        if (clock.at < roomAt) { clock.at += 11_000; throw refusedWith("OVERQUOTA"); }
        filedAt.set(id, clock.at);
        return null;
      },
      async messageInSent() { return false; },
      async close() { /* nothing held */ },
    });
    const sum = await pokeUntilFiled(w, open, clock, { budgetMs: 60_000 }, { cadence: true });
    expect({ filed: [...filedAt.keys()].sort(), gaveUp: sum.gaveUp, dropped: sum.dropped }).toEqual({ filed: [...ids].sort(), gaveUp: 0, dropped: 0 });
    // The wait starts when the slow answer ends.
    expect((Math.max(...filedAt.values()) - roomAt) / MIN, "minutes from room to the last copy in Sent").toBeLessThanOrEqual((10 * MIN + 11_000 + POKE_MS) / MIN);
  });

  it.each([[1, 11_000], [2, 11_000], [1, 1_000], [2, 1_000]] as const)(
    "on Cloud, over quota 6 days with %i letter(s) a day refused after %i ms: 0 copies deleted, each filed within ten minutes and a poke per pass of recovery",
    async (perDay, slowMs) => {
      const w = await setup();
      const healAt = NOW.getTime() + 6 * 24 * HOUR;
      const letters: number[] = [];
      for (let at = NOW.getTime(); at < healAt; at += (24 / perDay) * HOUR) letters.push(at);
      const clock = { at: NOW.getTime() };
      const filedAt = new Map<string, number>();
      const open: OpenSendAdapter = async () => ({
        async send() { throw new Error("never"); },
        async fileSentCopy(_raw: Buffer, id: string) {
          if (clock.at < healAt) { clock.at += slowMs; throw refusedWith("OVERQUOTA"); }
          filedAt.set(id, clock.at);
          return null;
        },
        async messageInSent() { return false; },
        async close() { /* nothing held */ },
      });
      const sum = await pokeUntilFiled(w, open, clock, { budgetMs: 60_000 }, { letters });
      expect({ letters: sum.letters.length, filed: filedAt.size, gaveUp: sum.gaveUp, dropped: sum.dropped })
        .toEqual({ letters: 6 * perDay, filed: 6 * perDay, gaveUp: 0, dropped: 0 });
      // The full mailbox's wait from its last slow answer, then one poke for each pass's window of copies.
      const bound = 10 * MIN + slowMs + POKE_MS * Math.ceil((6 * perDay) / SENT_COPY_PASS_WINDOW);
      expect((Math.max(...filedAt.values()) - healAt) / MIN, "minutes from recovery to the last copy in Sent").toBeLessThanOrEqual(bound / MIN);
    },
  );

  it("a filed copy starts its mailbox's ladder over: after it, a refusal waits a minute again, not a day", async () => {
    const w = await setup();
    for (let i = 0; i < 3; i += 1) await oweRow(w, i);
    const clock = { at: NOW.getTime() };
    const blipAt = NOW.getTime() + 31 * HOUR;
    let took = false;
    const asked: number[] = [];
    const open: OpenSendAdapter = async () => ({
      async send() { throw new Error("never"); },
      async fileSentCopy() {
        if (asked.at(-1) !== clock.at) asked.push(clock.at);
        // At its first look after `blipAt` the mailbox takes one copy, and is full again.
        if (clock.at >= blipAt && !took) { took = true; return null; }
        throw refusedWith("OVERQUOTA");
      },
      async messageInSent() { return false; },
      async close() { /* nothing held */ },
    });
    await pokeUntilFiled(w, open, clock, {}, { until: blipAt + 3 * HOUR });
    const after = asked.filter((t) => t >= blipAt);
    expect(took).toBe(true);
    expect((after[2]! - after[0]!) / MIN, "minutes from the filed copy to the second look after it").toBeLessThan(20);
  });

  it.each([
    // The ladder's day steps end an hour before the hold does.
    ["refusing", "(0, 60]", (m: number) => m > 0 && m <= 60, refusedNo],
    // Asked every ten minutes to the end of the hold.
    ["full", "[0, 10]", (m: number) => m >= 0 && m <= 10, () => refusedWith("OVERQUOTA")],
  ] as const)("a mailbox %s every copy past 7 days spends no attempt: each copy's last try comes %s minutes before its seventh day, and it is deleted then", async (_label, _range, inRange, refusal) => {
    const w = await setup();
    const ids = [await oweRow(w, 0), await oweRow(w, 2 * 3600)];
    const bounds = ids.map((_, i) => NOW.getTime() + i * 2 * HOUR + SEND_COPY_OWED_HOLD_MS);
    const clock = { at: NOW.getTime() };
    const tries = new Map<string, number[]>();
    const open: OpenSendAdapter = async () => ({
      async send() { throw new Error("never"); },
      async fileSentCopy(_raw: Buffer, id: string) {
        tries.set(id, [...(tries.get(id) ?? []), clock.at]);
        throw refusal();
      },
      async messageInSent() { return false; },
      async close() { /* nothing held */ },
    });
    const sum = await pokeUntilFiled(w, open, clock, {}, { until: bounds[1]! });
    // A poke a minute past the second copy's seventh day, whatever its mailbox's ladder says.
    const last = await runOwedSentCopyPass(bindDb(w.db, { account: null }), {
      openSendAdapter: open, resolveStorageCap: cap, sends: new SendService(), now: () => new Date(bounds[1]! + MIN),
    });
    expect({ gaveUp: sum.gaveUp + last.gaveUp, dropped: sum.dropped + last.dropped, owed: (await owedRows(w.db)).length })
      .toEqual({ gaveUp: 0, dropped: 2, owed: 0 });
    const lastTry = ids.map((id, i) => (bounds[i]! - Math.max(...tries.get(id)!)) / MIN);
    expect(lastTry.map(inRange), `minutes from each copy's last try to its seventh day: ${lastTry}`).toEqual([true, true]);
  });

  it("on Cloud, a copy the server refuses for its size 11 s into the pass waits alone: the healthy ones are filed within the hour, it is given up at once", async () => {
    const w = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) ids.push(await oweRow(w, i));
    const clock = { at: NOW.getTime() };
    const filedAt = new Map<string, number>();
    const open: OpenSendAdapter = async () => ({
      async send() { throw new Error("never"); },
      async fileSentCopy(_raw: Buffer, id: string) {
        // Refused slowly: past the pass's dial deadline, so no other copy is started after it.
        if (id === ids[0]) { clock.at += 11_000; throw refusedWith("TOOBIG"); }
        filedAt.set(id, clock.at);
        return null;
      },
      async messageInSent() { return false; },
      async close() { /* nothing held */ },
    });
    const sum = await pokeUntilFiled(w, open, clock, { budgetMs: 60_000 });
    const last = Math.max(...ids.slice(1).map((id) => filedAt.get(id) ?? Infinity));
    expect((last - NOW.getTime()) / MIN, "minutes until the healthy copies are in Sent").toBeLessThan(60);
    expect({ gaveUp: sum.gaveUp, dropped: sum.dropped }).toEqual({ gaveUp: 1, dropped: 0 });
  });

  it.each([
    [1, 4, "owed with it", 1, false],
    // Written after its first refusal, they are due after it: it is tried first once more.
    [1, 4, "written a minute apart after it", 2, true],
    [2, 4, "owed with them", 2, false],
    // More than one claim takes: the copies left out of a claim keep their turn.
    [1, 10, "owed with it", 2, false],
    [2, 7, "owed with them", 3, false],
    [2, 10, "owed with them", 3, false],
    [3, 6, "owed with them", 4, false],
    [5, 4, "owed with them", 6, false],
  ] as const)(
    "on Cloud, the %i oldest copies refused 'NO [LIMIT]' 11 s into the pass, %i healthy ones %s: these are in Sent within %i step(s) of the ladder, and each refused one is kept to its seventh day, never given up",
    async (refusing, healthyCount, _label, steps, later) => {
      const w = await setup();
      const refused: string[] = [];
      for (let i = 0; i < refusing; i += 1) refused.push(await oweRow(w, i));
      const healthy: string[] = [];
      if (!later) for (let k = 1; k <= healthyCount; k += 1) healthy.push(await oweRow(w, k * 20));
      const clock = { at: NOW.getTime() };
      const filedAt = new Map<string, number>();
      const open: OpenSendAdapter = async () => ({
        async send() { throw new Error("never"); },
        async fileSentCopy(_raw: Buffer, id: string) {
          // A code that names no letter, answered past the dial deadline: whose refusal it is cannot be told.
          if (refused.includes(id)) { clock.at += 11_000; throw refusedWith("LIMIT"); }
          filedAt.set(id, clock.at);
          return null;
        },
        async messageInSent() { return false; },
        async close() { /* nothing held */ },
      });
      const letters = later ? Array.from({ length: healthyCount }, (_, k) => NOW.getTime() + (k + 1) * MIN) : [];
      const sum = await pokeUntilFiled(w, open, clock, { budgetMs: 60_000 }, { letters, cadence: true });
      healthy.push(...sum.letters);
      const last = Math.max(...healthy.map((id) => filedAt.get(id) ?? Infinity));
      expect((last - NOW.getTime()) / MIN, "minutes until the healthy copies are in Sent").toBeLessThanOrEqual(ladderSteps(steps) / MIN);
      // Once the mailbox takes one, those the claim left out follow at the next poke: their turn outlasts the ladder's.
      const first = Math.min(...healthy.map((id) => filedAt.get(id)!));
      expect((last - first) / MIN, "minutes from the first healthy copy in Sent to the last").toBeLessThanOrEqual(POKE_MS / MIN);
      expect({ gaveUp: sum.gaveUp, dropped: sum.dropped, owed: (await owedRows(w.db)).length })
        .toEqual({ gaveUp: 0, dropped: refusing, owed: 0 });
    },
  );

  it("on Cloud, an outage piles up 9 letters half an hour apart, then the 2 oldest are refused 'NO [OVERQUOTA]' 11 s into the pass: the 7 others are in Sent within three steps of the ladder, not at the seventh day", async () => {
    const w = await setup();
    const outageEnd = NOW.getTime() + 5 * HOUR;
    const ids: string[] = [];
    const clock = { at: NOW.getTime() };
    const filedAt = new Map<string, number>();
    const open: OpenSendAdapter = async () => {
      if (clock.at < outageEnd) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
      return {
        async send() { throw new Error("never"); },
        async fileSentCopy(_raw: Buffer, id: string) {
          // The two oldest no longer fit the nearly full mailbox; the server says so slowly and names no letter.
          if (id === ids[0] || id === ids[1]) { clock.at += 11_000; throw refusedWith("OVERQUOTA"); }
          filedAt.set(id, clock.at);
          return null;
        },
        async messageInSent() { return false; },
        async close() { /* nothing held */ },
      };
    };
    const letters = Array.from({ length: 9 }, (_, j) => NOW.getTime() + j * 30 * MIN);
    const sum = await pokeUntilFiled(w, open, clock, { budgetMs: 60_000 }, { letters, cadence: true, recorded: ids });
    const last = Math.max(...ids.slice(2).map((id) => filedAt.get(id) ?? Infinity));
    // The outage climbed the ladder to its day-long step; past it the 2 refused copies take one step each.
    expect((last - outageEnd) / HOUR, "hours from the outage's end to the last healthy copy in Sent").toBeLessThanOrEqual(3 * 24 + 1);
    expect({ gaveUp: sum.gaveUp, dropped: sum.dropped, owed: (await owedRows(w.db)).length }).toEqual({ gaveUp: 0, dropped: 2, owed: 0 });
  });

  it("a mailbox's turns at the column's limit are numbered again: the copy refused goes behind the other, which is filed at the next try", async () => {
    const w = await setup();
    const refused = await oweRow(w, 0);
    const healthy = await oweRow(w, 1);
    // Both on a long run of refusals; the refused copy tried a turn before the healthy one, at the limit.
    const run = 50 * 100;
    await w.db.update(outboundSentCopies).set({ attempts: run + (SENT_COPY_TURN_MAX - 1) * SENT_COPY_TURN_UNIT })
      .where(eq(outboundSentCopies.createdAt, NOW));
    await w.db.update(outboundSentCopies).set({ attempts: run + SENT_COPY_TURN_MAX * SENT_COPY_TURN_UNIT })
      .where(eq(outboundSentCopies.createdAt, new Date(NOW.getTime() + 1000)));
    const clock = { at: NOW.getTime() };
    const filedAt = new Map<string, number>();
    const open: OpenSendAdapter = async () => ({
      async send() { throw new Error("never"); },
      async fileSentCopy(_raw: Buffer, id: string) {
        if (id === refused) { clock.at += 11_000; throw refusedWith("LIMIT"); }
        filedAt.set(id, clock.at);
        return null;
      },
      async messageInSent() { return false; },
      async close() { /* nothing held */ },
    });
    await pokeUntilFiled(w, open, clock, { budgetMs: 60_000 }, { cadence: true, until: NOW.getTime() + 3 * 24 * HOUR });
    expect(((filedAt.get(healthy) ?? Infinity) - NOW.getTime()) / HOUR, "hours until the healthy copy is in Sent").toBeLessThanOrEqual(25);
  });

  it("a mailbox's wait moves no copy earlier: another pass's lease and a door row's settle stand, and each copy is appended once", async () => {
    const w = await setup();
    const inFlight = await oweRow(w, 0);
    const refused = await oweRow(w, 1, { due: NOW.getTime() + 1_000 });
    // As Cloud's door leaves it: first due after its settle.
    const settling = await oweRow(w, 2, { due: NOW.getTime() + 85_000 });
    const clock = { at: NOW.getTime() };
    const appended: string[] = [];
    const filedAt = new Map<string, number>();
    let reached!: () => void;
    const atAppend = new Promise<void>((r) => { reached = r; });
    let land!: () => void;
    const landed = new Promise<void>((r) => { land = r; });
    let slow = true;
    const open: OpenSendAdapter = async () => ({
      async send() { throw new Error("never"); },
      async fileSentCopy(_raw: Buffer, id: string) {
        if (appended.includes(id)) return null;
        // The first pass's APPEND, looked for in Sent before it is answered, lands late.
        if (id === inFlight && slow) { slow = false; reached(); await landed; }
        else if (clock.at < NOW.getTime() + MIN) throw refusedWith("OVERQUOTA");
        appended.push(id);
        filedAt.set(id, clock.at);
        return null;
      },
      async messageInSent(id: string) { return appended.includes(id); },
      async close() { /* nothing held */ },
    });
    const pass = (at: number) => runOwedSentCopyPass(bindDb(w.db, { account: null }), {
      openSendAdapter: open, resolveStorageCap: cap, sends: new SendService(), now: () => new Date(at),
    });
    const firstPass = pass(NOW.getTime());
    await atAppend;
    clock.at = NOW.getTime() + 1_000;
    await pass(clock.at);
    clock.at = NOW.getTime() + 62_000;
    await pass(clock.at);
    land();
    await firstPass;
    clock.at = NOW.getTime() + 85_000;
    await pass(clock.at);
    expect([...appended].sort(), "each copy appended once").toEqual([inFlight, refused, settling].sort());
    expect((filedAt.get(settling) ?? 0) - NOW.getTime(), "ms until the door's row is filed").toBeGreaterThanOrEqual(85_000);
  });

  it.each([
    // Its fourth refusal of its own comes next: six hours of its own wait follow, until a copy files.
    ["PARSE", [NOW.getTime() + SEND_COPY_OWED_WAITS_MS[3]!], [NOW.getTime() + POKE_MS], 0],
    // Refused for its size: given up at once, whatever its count.
    ["TOOBIG", [], [], 1],
  ] as const)("a copy charged in the pass (%s) keeps its own fate when its mailbox then waits on its ladder", async (code, held, owed, gaveUp) => {
    const w = await setup();
    const charged = await oweRow(w, 0);
    const other = await oweRow(w, 1);
    await w.db.update(outboundSentCopies).set({ attempts: 3 });
    const clock = { at: NOW.getTime() };
    const tries = new Map<string, number>();
    const open: OpenSendAdapter = async () => ({
      async send() { throw new Error("never"); },
      async fileSentCopy(_raw: Buffer, id: string) {
        tries.set(id, (tries.get(id) ?? 0) + 1);
        if (id === charged) throw refusedWith(code);
        // The other is refused past the dial deadline: its mailbox waits.
        if (clock.at < NOW.getTime() + MIN) { clock.at += 11_000; throw refusedWith("OVERQUOTA"); }
        return null;
      },
      async messageInSent() { return false; },
      async close() { /* nothing held */ },
    });
    const pass = () => runOwedSentCopyPass(bindDb(w.db, { account: null }), {
      openSendAdapter: open, resolveStorageCap: cap, sends: new SendService(), now: () => new Date(clock.at), budgetMs: 60_000,
    });
    const first = await pass();
    const ownOf = async () => {
      const [s] = await w.db.select({ sendId: outboundSends.id }).from(outboundSends).where(eq(outboundSends.providerMessageId, charged));
      return (await owedRows(w.db)).filter((r) => r.sendId === s!.sendId).map((r) => r.nextAttemptAt.getTime());
    };
    expect(await ownOf(), "the charged copy, while its mailbox waits on its ladder").toEqual(held);
    clock.at = NOW.getTime() + POKE_MS;
    await pass();
    // The other copy is filed: its mailbox has room, and the charged copy is due at once.
    expect({ charged: tries.get(charged), other: tries.get(other), owed: (await owedRows(w.db)).map((r) => r.nextAttemptAt.getTime()), gaveUp: first.gaveUp })
      .toEqual({ charged: 1, other: 2, owed, gaveUp });
  });

  it("a copy filed in Sent makes its mailbox's waiting copies due: never one a pass may hold, never another mailbox's", async () => {
    const w = await setup();
    const [mb2] = await w.db.insert(mailboxes).values({ accountId: w.A, provider: "imap", address: "mila2@lichtgrat.example" }).returning();
    const [mbB] = await w.db.insert(mailboxes).values({ accountId: w.B, provider: "imap", address: "jon@lichtgrat.example" }).returning();
    const at = NOW.getTime();
    const owe = (i: number, due: number, more: { accountId?: string; mailboxId?: string; attempts?: number } = {}) => oweRow(w, i, { due, ...more });
    const due = {
      // On the ladder's day step, its run of 4 and one attempt of its own.
      ladder: await owe(0, at + 24 * HOUR, { attempts: 401 }),
      // Its own wait of an hour.
      ownWait: await owe(1, at + HOUR, { attempts: 3 }),
      // Leased by a pass now, half a minute ago, and by one whose clock runs half a minute ahead.
      leased: await owe(2, at + SEND_COPY_OWED_CLAIM_MS),
      leasedEarlier: await owe(3, at - 30_000 + SEND_COPY_OWED_CLAIM_MS),
      leasedAhead: await owe(4, at + 30_000 + SEND_COPY_OWED_CLAIM_MS),
      // As Cloud's door leaves it, first due after its settle.
      settling: await owe(5, at + 85_000),
      otherMailbox: await owe(6, at + 24 * HOUR, { mailboxId: mb2!.id, attempts: 400 }),
      otherAccount: await owe(7, at + 24 * HOUR, { accountId: w.B, mailboxId: mbB!.id, attempts: 400 }),
    };
    // A copy kept without its files, waiting six hours on its own clock.
    const files = await owe(8, SEND_COPY_OWED_STAGED_NOT_DUE.getTime());
    const kept = (await w.db.select({ sendId: outboundSends.id }).from(outboundSends).where(eq(outboundSends.providerMessageId, files)))[0]!.sendId;
    await w.db.update(outboundSentCopies).set({
      stagedParts: "{}", rawB64: "", filesUntil: new Date(at + 20 * HOUR), filesNextAttemptAt: new Date(at + 6 * HOUR),
    }).where(eq(outboundSentCopies.sendId, kept));
    await owedCopiesDueNow(w.ctx, w.mailboxId);
    const rows = await owedRows(w.db);
    const byId = async (id: string) => {
      const [s] = await w.db.select({ sendId: outboundSends.id }).from(outboundSends).where(eq(outboundSends.providerMessageId, id));
      return rows.find((r) => r.sendId === s!.sendId)!;
    };
    const read = async (id: string) => { const r = await byId(id); return { next: r.nextAttemptAt.getTime() - at, attempts: r.attempts }; };
    expect({
      ladder: await read(due.ladder), ownWait: await read(due.ownWait), leased: await read(due.leased),
      leasedEarlier: await read(due.leasedEarlier), leasedAhead: await read(due.leasedAhead), settling: await read(due.settling),
      otherMailbox: await read(due.otherMailbox), otherAccount: await read(due.otherAccount),
    }).toEqual({
      ladder: { next: 0, attempts: 1 }, ownWait: { next: 0, attempts: 3 },
      leased: { next: SEND_COPY_OWED_CLAIM_MS, attempts: 0 }, leasedEarlier: { next: SEND_COPY_OWED_CLAIM_MS - 30_000, attempts: 0 },
      leasedAhead: { next: SEND_COPY_OWED_CLAIM_MS + 30_000, attempts: 0 }, settling: { next: 85_000, attempts: 0 },
      otherMailbox: { next: 24 * HOUR, attempts: 400 }, otherAccount: { next: 24 * HOUR, attempts: 400 },
    });
    const staged = await byId(files);
    expect({ next: staged.nextAttemptAt.getTime(), filesNext: staged.filesNextAttemptAt?.getTime() }, "a copy kept without its files")
      .toEqual({ next: SEND_COPY_OWED_STAGED_NOT_DUE.getTime(), filesNext: at });
  });

  it.each([["self-host", OWED_COPY_SELF_HOST], ["Cloud", OWED_COPY_CLOUD], ["the local engine", true]] as const)(
    "%s: a letter whose copy files makes the copies its mailbox still owes due at once",
    async (_label, policy) => {
      const w = await setup();
      const waiting = await oweRow(w, 0, { due: NOW.getTime() + 6 * HOUR, attempts: 400 });
      const smtp = slowSmtp();
      const res = await svc.send(w.ctx, await w.newDraft(), "room-again", {
        openSendAdapter: smtp.factory, resolveStorageCap: cap, keepOwedCopy: policy, copyOutlivesAnswer: true,
        copyTiming: { graceMs: 2_000, deadlineMs: 2_000, waitsMs: [0] },
      });
      expect(res.sentCopy).toBe("filed");
      const rows = await owedRows(w.db);
      expect(rows.map((r) => ({ next: r.nextAttemptAt.getTime(), run: Math.floor(r.attempts / SEND_COPY_OWED_MAILBOX_UNIT) % 100 })), waiting)
        .toEqual([{ next: NOW.getTime(), run: 0 }]);
    },
  );

  it.each([["files it", true], ["is refused", false]] as const)(
    "a copy past its seventh day that another pass is filing is not deleted under it: that pass %s, and a pass after it deletes what is left",
    async (_label, takes) => {
      const w = await setup();
      // Recorded half a minute short of seven days before NOW: past its hold a minute later.
      await oweRow(w, 30 - SEND_COPY_OWED_HOLD_MS / 1000);
      let reached!: () => void;
      const atAppend = new Promise<void>((r) => { reached = r; });
      let answer!: () => void;
      const answered = new Promise<void>((r) => { answer = r; });
      const open: OpenSendAdapter = async () => ({
        async send() { throw new Error("never"); },
        async fileSentCopy() {
          reached();
          await answered;
          if (!takes) throw refusedWith("OVERQUOTA");
          return null;
        },
        async messageInSent() { return false; },
        async close() { /* nothing held */ },
      });
      const pass = (at: number) => runOwedSentCopyPass(bindDb(w.db, { account: null }), {
        openSendAdapter: open, resolveStorageCap: cap, sends: new SendService(), now: () => new Date(at),
      });
      const filing = pass(NOW.getTime());
      await atAppend;
      const meanwhile = await pass(NOW.getTime() + MIN);
      answer();
      const filer = await filing;
      const after = await pass(NOW.getTime() + 2 * MIN);
      expect({ meanwhile: meanwhile.dropped, filed: filer.filed, after: after.dropped, owed: (await owedRows(w.db)).length })
        .toEqual({ meanwhile: 0, filed: takes ? 1 : 0, after: takes ? 0 : 1, owed: 0 });
    },
  );

  // The desktop's store (PGlite) has no autovacuum; SQLite reuses freed pages on its own.
  const tableBytes = async (db: Awaited<ReturnType<typeof setup>>["db"]) => Number(((await db.execute(
    sql`select pg_total_relation_size('outbound_sent_copies')::text as n`)) as unknown as { rows: { n: string }[] }).rows[0]!.n);
  const MB = 1024 * 1024;

  it.skipIf(process.env.OHMAIL_TEST_DIALECT === "sqlite")("a healthy 10 MB send leaves none of its bytes in the store once its copy is filed", async () => {
    const w = await setup();
    const empty = await tableBytes(w.db);
    const smtp = slowSmtp({ bodyBytes: 10 * MB });
    const res = await svc.send(w.ctx, await w.newDraft(), "owed-healthy", {
      openSendAdapter: smtp.factory, resolveStorageCap: cap, keepOwedCopy: true, copyOutlivesAnswer: true,
      copyTiming: { graceMs: 30_000, deadlineMs: 30_000, waitsMs: [0] },
    });
    expect(res.sentCopy).toBe("filed");
    expect(await owedRows(w.db)).toEqual([]);
    // The indexes keep their emptied pages for reuse (about 0.3 MB here); the 13 MB of bytes go.
    expect(await tableBytes(w.db) - empty, "dead space left behind").toBeLessThan(MB);
  }, 60_000);

  it.skipIf(process.env.OHMAIL_TEST_DIALECT === "sqlite")("an owed 10 MB copy takes about its encoded size, and none once filed late", async () => {
    const o = await owedSend(undefined, 10 * MB);
    expect(o.res.sentCopy).toBe("pending");
    expect(await tableBytes(o.db), "bytes on disk for one owed copy").toBeLessThan(1.6 * o.smtp.state.raws[0]!.length);
    o.reachable();
    const out = await new SendService().fileOwedCopies(o.ctx, o.mailboxId, { openSendAdapter: o.smtp.factory, resolveStorageCap: cap });
    expect(out.filed).toBe(1);
    expect(await tableBytes(o.db), "dead space left behind").toBeLessThan(MB);
  }, 60_000);

  it.skipIf(process.env.OHMAIL_TEST_DIALECT === "sqlite")("a server's store is left to its own vacuum: no VACUUM after a filed copy", async () => {
    const w = await setup();
    const empty = await tableBytes(w.db);
    const res = await svc.send(w.ctx, await w.newDraft(), "owed-server", {
      openSendAdapter: slowSmtp({ bodyBytes: 4 * MB }).factory, resolveStorageCap: cap,
      keepOwedCopy: OWED_COPY_SELF_HOST, copyOutlivesAnswer: true, copyTiming: { graceMs: 30_000, deadlineMs: 30_000, waitsMs: [0] },
    });
    expect({ sentCopy: res.sentCopy, rows: await owedRows(w.db) }).toEqual({ sentCopy: "filed", rows: [] });
    expect(await tableBytes(w.db) - empty, "the deleted bytes' space is not reclaimed here").toBeGreaterThan(2 * MB);
  }, 60_000);
});

/**
 * SEND AGAIN: the held attempt goes again under its own Message-ID and content claim, Sent checked
 * first, one row per press. A mail server double: what it took, what its Sent folder holds, and how
 * the next submission and the next look end.
 */
function heldServer() {
  const s = {
    sentFolder: [] as string[], taken: [] as OutboundMessage[], dials: 0, looks: 0,
    submit: "ok" as "ok" | "lost" | "drop" | "hold", look: "answer" as "answer" | "hang", dial: "ok" as "ok" | "refused",
  };
  let hold: () => void = () => undefined;
  const factory: OpenSendAdapter = async () => {
    s.dials += 1;
    if (s.dial === "refused") throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    return {
      async send(msg: OutboundMessage, opts?: SendOptions) {
        if (s.submit === "drop") throw new SendNotSubmitted("data", Object.assign(new Error("closed"), { code: "ECONNECTION" }));
        if (s.submit === "hold") await new Promise<void>((r) => { hold = r; });
        await opts?.beforeRelease?.();
        s.taken.push(msg);
        // Taken, and the answer lost on the way back.
        if (s.submit === "lost") throw Object.assign(new Error("Timeout"), { code: "ETIMEDOUT" });
        return { providerMessageId: msg.messageId! };
      },
      async messageInSent(id: string) {
        s.looks += 1;
        if (s.look === "hang") return new Promise<boolean>(() => undefined);
        return s.sentFolder.includes(id);
      },
      async close() { /* nothing held */ },
    };
  };
  return { s, factory, release: () => hold() };
}

const PHOTO = { filename: "photo.jpg", contentType: "image/jpeg", content: Buffer.alloc(684 * 1024, 7) };

/** A photo letter the server took and whose answer was lost: held `unverified`, nothing in Sent. */
async function heldLetter() {
  const w = await setup();
  const draftId = await w.newDraft();
  const mail = heldServer();
  mail.s.submit = "lost";
  const first = await svc.send(w.ctx, draftId, "first", { openSendAdapter: mail.factory }, { attachments: [PHOTO] });
  expect(first.status).toBe("unverified");
  const rows = async () => w.db.select().from(outboundSends).where(eq(outboundSends.draftId, draftId));
  const held = (await rows())[0]!;
  const draft = async () => (await w.db.select().from(drafts).where(eq(drafts.id, draftId)))[0]!;
  const again = (key: string, input: Record<string, unknown> = { attachments: [PHOTO] }, more: Record<string, unknown> = {}) =>
    svc.send(w.ctx, draftId, key, { openSendAdapter: mail.factory, ...more } as never, { again: true, ...input } as never)
      .then((r) => r, (e: unknown) => e);
  return { ...w, draftId, mail, held, rows, draft, again };
}

describe("Send again: the held message, once, under its own Message-ID", () => {
  it("found in Sent on the press's own look: nothing is submitted and the press says the earlier send", async () => {
    const h = await heldLetter();
    h.mail.s.sentFolder.push(h.held.mintedMessageId);
    h.mail.s.submit = "ok";
    const out = await h.again("again-1") as { status: string; firstSend?: unknown };
    expect(out).toMatchObject({ status: "sent", firstSend: { status: "sent" } });
    expect(h.mail.s.taken, "only the first press was taken").toHaveLength(1);
    const rows = await h.rows();
    expect(rows.map((r) => [r.idempotencyKey, r.status, r.resolvedBy]).sort()).toEqual([
      ["again-1", "sent", "sent_folder"], ["first", "unverified", "resent"],
    ]);
    expect((await h.draft()).status).toBe("sent");
    expect(await h.again("again-1"), "its replay still says the earlier send").toMatchObject({ firstSend: { status: "sent" } });
    const fresh = await svc.send(h.ctx, h.draftId, "fresh", { openSendAdapter: h.mail.factory }).then((r) => r, (e: unknown) => e);
    expect(fresh, "an ordinary fresh-key press is still refused").toMatchObject({ httpStatus: 409 });
  });

  it("found in the mirror: answered without a dial", async () => {
    const h = await heldLetter();
    const dials = h.mail.s.dials;
    await h.db.insert(messages).values({
      accountId: h.A, mailboxId: h.mailboxId, messageIdHeader: h.held.mintedMessageId.replace(/[<>]/g, ""),
      bodyHash: randomUUID(), dedupKey: randomUUID(), subject: "Re: hi", fromAddress: "mila@lichtgrat.example",
      snippet: "Thanks!", nativeLocator: { folder: "Sent", ref: "1:9" },
    });
    expect(await h.again("again-m")).toMatchObject({ status: "sent", firstSend: { status: "sent" } });
    expect(h.mail.s.dials, "no dial").toBe(dials);
    expect(h.mail.s.taken).toHaveLength(1);
  });

  it("not in Sent: exactly one submission, with the held Message-ID and the photo", async () => {
    const h = await heldLetter();
    h.mail.s.submit = "ok";
    const went = await h.again("again-2") as { status: string; firstSend?: unknown };
    expect(went).toMatchObject({ status: "sent" });
    expect(went.firstSend, "this press sent it").toBeUndefined();
    expect(h.mail.s.taken).toHaveLength(2);
    expect(h.mail.s.taken[1]!.messageId, "the same message, not a new one").toBe(h.held.mintedMessageId);
    expect(h.mail.s.taken[1]!.attachments?.map((a) => [a.filename, a.content.byteLength])).toEqual([["photo.jpg", 684 * 1024]]);
    expect(h.mail.s.looks, "Sent was looked in before it went").toBe(2);
    expect((await h.draft()).status).toBe("sent");
    const replay = await h.again("again-2") as { status: string; firstSend?: unknown };
    expect(replay, "its key answers its replay").toMatchObject({ status: "sent" });
    expect(replay.firstSend, "the replay of the press that sent it never says nothing went").toBeUndefined();
    expect(h.mail.s.taken).toHaveLength(2);
  });

  it("a Send later held unverified goes again with its own Message-ID", async () => {
    const w = await setup();
    // As the schedule pass leaves it: a draft again, its appointment and key standing.
    const [d] = await w.db.insert(drafts).values({
      accountId: w.A, mailboxId: w.mailboxId, subject: "later", body: "words", to: [{ name: null, address: "you@example.com" }],
      status: "draft", sendAt: new Date(NOW.getTime() - 60_000), sendKey: "sched-key",
    }).returning();
    const mail = heldServer();
    mail.s.submit = "lost";
    expect((await svc.send(w.ctx, d!.id, "sched-key", { openSendAdapter: mail.factory })).status).toBe("unverified");
    mail.s.submit = "ok";
    expect(await svc.send(w.ctx, d!.id, "again-s", { openSendAdapter: mail.factory }, { again: true }).then((r) => r, (e: unknown) => e))
      .toMatchObject({ status: "sent" });
    expect(mail.s.taken.map((m) => m.messageId)).toEqual([mail.s.taken[0]!.messageId, mail.s.taken[0]!.messageId]);
  });

  it("other files are refused, and nothing is written", async () => {
    const h = await heldLetter();
    const dials = h.mail.s.dials;
    expect(await h.again("again-3", {})).toMatchObject({ code: "send_again_changed", httpStatus: 409, retryable: false });
    const rows = await h.rows();
    expect(rows.map((r) => [r.idempotencyKey, r.status, r.resolvedBy])).toEqual([["first", "unverified", null]]);
    expect({ draft: (await h.draft()).status, dials: h.mail.s.dials }).toEqual({ draft: "unverified", dials });
  });

  it("a replay of an unconfirmed Send again submits nothing more", async () => {
    const h = await heldLetter();
    expect(await h.again("again-4")).toMatchObject({ status: "unverified" });
    expect(h.mail.s.taken).toHaveLength(2);
    expect(await h.again("again-4")).toMatchObject({ status: "unverified" });
    expect(await svc.send(h.ctx, h.draftId, "first", { openSendAdapter: h.mail.factory }).then((r) => r, (e: unknown) => e))
      .toMatchObject({ status: "unverified" });
    expect(h.mail.s.taken, "no replay sends").toHaveLength(2);
    expect(h.mail.s.taken.map((m) => m.messageId)).toEqual([h.held.mintedMessageId, h.held.mintedMessageId]);
  });

  it("a second key while one runs is refused as in flight, never retryable", async () => {
    const h = await heldLetter();
    h.mail.s.submit = "hold";
    const running = h.again("again-5", { attachments: [PHOTO] }, { attemptCeilingMs: 60_000 });
    for (let i = 0; i < 200 && (await h.draft()).status !== "sending"; i += 1) await new Promise((r) => { setTimeout(r, 5); });
    expect(await h.again("again-6")).toMatchObject({ code: "send_again_in_flight", retryable: false });
    h.mail.release();
    expect(await running).toMatchObject({ status: "sent" });
    expect(h.mail.s.taken).toHaveLength(2);
  });

  it("a refused dial, a dropped upload or a look that never answers holds it again, never re-armed", async () => {
    const h = await heldLetter();
    h.mail.s.dial = "refused";
    expect(await h.again("again-7", { attachments: [PHOTO] }, { rearmTransient: true }))
      .toMatchObject({ code: "send_unreachable", retryable: false });
    h.mail.s.dial = "ok";
    h.mail.s.submit = "drop";
    expect(await h.again("again-8")).toMatchObject({ code: "send_upload_dropped", retryable: false });
    h.mail.s.look = "hang";
    expect(await h.again("again-9", { attachments: [PHOTO] }, { attemptCeilingMs: 50 }))
      .toMatchObject({ code: "send_again_unchecked", httpStatus: 424, retryable: false });
    const rows = (await h.rows()).sort((a, b) => a.idempotencyKey.localeCompare(b.idempotencyKey));
    expect(rows.map((r) => [r.idempotencyKey, r.status, r.retryUntil, r.resolvedBy, r.mintedMessageId === h.held.mintedMessageId])).toEqual([
      ["again-7", "unverified", null, "resent", true], ["again-8", "unverified", null, "resent", true],
      ["again-9", "unverified", null, null, true], ["first", "unverified", null, "resent", true],
    ]);
    expect((await h.draft()).status).toBe("unverified");
    expect(h.mail.s.taken).toHaveLength(1);
  });
});

describe("a Sent folder made after connecting is recorded by the send that files into it", () => {
  /** A send whose copy the adapter appended to `folder`; `seenAtTx` is the column at each transaction's start. */
  async function sendInto(folder: string, over: { recorded?: string; failFill?: boolean } = {}) {
    const s = await setup();
    if (over.recorded) await s.db.update(mailboxes).set({ sentFolder: over.recorded }).where(eq(mailboxes.id, s.mailboxId));
    const column = async () =>
      (await s.db.select({ f: mailboxes.sentFolder }).from(mailboxes).where(eq(mailboxes.id, s.mailboxId)))[0]!.f;
    const seenAtTx: Array<string | null> = [];
    const db = s.db as unknown as { transaction: (...a: unknown[]) => unknown; update: (t: unknown) => unknown };
    const tx = db.transaction.bind(db);
    db.transaction = async (...a: unknown[]) => { seenAtTx.push(await column()); return tx(...a); };
    if (over.failFill) {
      const update = db.update.bind(db);
      db.update = (t: unknown) => { if (t === mailboxes) throw new Error("store gone"); return update(t); };
    }
    const warns: string[] = [];
    const draftId = await s.newDraft();
    const factory: OpenSendAdapter = async () => ({
      async send(msg: OutboundMessage) {
        const raw = Buffer.from(`Message-ID: ${msg.messageId!}\r\nFrom: mila@lichtgrat.example\r\nTo: you@example.com\r\nSubject: Re: hi\r\n\r\nThanks!\r\n`);
        return { providerMessageId: msg.messageId!, appended: { locator: { folder, ref: "9:1" }, raw } };
      },
      async messageInSent() { return false; },
      async close() { /* nothing open */ },
    });
    const res = await svc.send(s.ctx, draftId, "k-sent-folder", {
      openSendAdapter: factory, resolveStorageCap: async () => UNMETERED_STORAGE_CAP,
      log: { info: () => undefined, warn: (e: string) => { warns.push(e); }, error: () => undefined } as never,
    });
    const projected = await s.db.select({ id: messages.id }).from(messages)
      .where(eq(messages.messageIdHeader, res.providerMessageId!.replace(/^<|>$/g, "")));
    return { res, column: await column(), seenAtTx, projected, warns, s };
  }

  it("an append to 'Envoyés' fills the empty column before the projection's transaction runs", async () => {
    const o = await sendInto("Envoyés");
    expect(o.res.status).toBe("sent");
    expect(o.column).toBe("Envoyés");
    expect(o.seenAtTx.at(-1), "the projection ran before the folder was recorded").toBe("Envoyés");
    expect(o.projected).toHaveLength(1);
  });

  it("CONTROL: a recorded 'Sent Items' is kept", async () => {
    expect((await sendInto("Envoyés", { recorded: "Sent Items" })).column).toBe("Sent Items");
  });

  it("a fill that throws still projects the row, and the send answers sent", async () => {
    const o = await sendInto("Envoyés", { failFill: true });
    expect(o.res.status).toBe("sent");
    expect(o.projected).toHaveLength(1);
    expect(o.warns).toContain("sent_folder_record_failed");
  });

  it("INBOX is never written, in any spelling; another account's id writes nothing", async () => {
    expect((await sendInto("INBOX")).column).toBeNull();
    const { s } = await sendInto("INBOX");
    const repo = makeDrizzleRepo(s.db as never);
    await repo.fillMailboxSentFolder(s.A, s.mailboxId, "Inbox");
    await repo.fillMailboxSentFolder(s.B, s.mailboxId, "Envoyés");
    const [row] = await s.db.select({ f: mailboxes.sentFolder }).from(mailboxes).where(eq(mailboxes.id, s.mailboxId));
    expect(row!.f, "an account that does not own the mailbox recorded its Sent folder").toBeNull();
    await repo.fillMailboxSentFolder(s.A, s.mailboxId, "Envoyés");
    const [own] = await s.db.select({ f: mailboxes.sentFolder }).from(mailboxes).where(eq(mailboxes.id, s.mailboxId));
    expect(own!.f).toBe("Envoyés");
  });
});
