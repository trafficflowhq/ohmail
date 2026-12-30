import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { accountSettings, accountStorage, attachments, drafts, mailboxes, messages, messageBodies, outboundSends, threads } from "@trafficflow/db";
import { eq } from "drizzle-orm";
import { FORWARD_MAX_RAW_BYTES, dbFor, forwardedDate, draftsService, sendService } from "@trafficflow/services/mail";
import type { ServiceContext, AttachmentAdapter, OpenAdapter } from "@trafficflow/services/mail";
import { htmlToPlainText, normalizeMime, prepareHtmlForStorage, STORED_HTML_CAP_BYTES, textFromHtml } from "@trafficflow/core/mail";
import type { SendAdapter, OutboundMessage, SendOptions } from "@trafficflow/core/mail";
import { SEND_MAX_ATTACHMENT_PARTS } from "@trafficflow/core/attachment-limits";
import { MessageGoneError, RawMessageTooLargeError, outboundToMail } from "@trafficflow/core/adapters/imap";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { FIXED_NOW, makeDeps, seedMailbox, seedMessage, seedSession, seedBody } from "../../api/test/helpers.js";

/**
 * FORWARDING, BUILT ON THE SERVER (slice 1b).
 *
 * A forward carries only `forwardOf` from the client; the server reads the original, refuses a
 * `no_forward` one, quotes it into the body, and STREAMS its attachments from IMAP at send —
 * persisting nothing. Driven at the service seam (not the route) because the forwarded-attachment
 * fetch adapter is injected there, and both adapters here are spies: no socket opens.
 *
 * The three assertions that matter, each mutation-watched below:
 *  · a `no_forward` original is REFUSED (the sensitive-leak gate);
 *  · the quoted original and its streamed attachments reach the ONE outgoing message;
 *  · the send reuses the up-front minted Message-ID (the crash-safe idempotency is unchanged).
 */

interface SendSpy {
  delivered: OutboundMessage[];
  openSendAdapter: () => Promise<SendAdapter>;
}
function sendSpy(): SendSpy {
  const spy: SendSpy = {
    delivered: [],
    openSendAdapter: async () => ({
      async send(msg: OutboundMessage) {
        spy.delivered.push(msg);
        return { providerMessageId: msg.messageId ?? "<none>" };
      },
      async messageInSent() { return false; },
      async close() { /* nothing */ },
    }),
  };
  return spy;
}

/** A fetch adapter that returns fixed bytes for any part, recording the parts it was asked for. */
function fetchSpy(parts: Record<string, Uint8Array>): { openFetchAdapter: OpenAdapter; asked: string[] } {
  const asked: string[] = [];
  const openFetchAdapter: OpenAdapter = async (): Promise<AttachmentAdapter> => ({
    async fetchPart(_loc, partId) {
      const key = partId ?? "1";
      asked.push(key);
      return { contentType: "application/octet-stream", filename: `part-${key}.bin`, body: parts[key] ?? new Uint8Array() };
    },
    async close() { /* nothing */ },
  });
  return { openFetchAdapter, asked };
}

async function world(opts: {
  noForward?: boolean;
  withAttachment?: boolean;
  /** The author's own note above the quote. `""` is the note-less forward — see the block below. */
  note?: string;
  /** The forward draft's rich half, when the case under test is a RICH note-less forward. */
  noteHtml?: string;
  /** The ORIGINAL's stored html, so the quote's html arm can be exercised. */
  origHtml?: string;
} = {}) {
  const { db } = await makeDeps(FIXED_NOW);
  const s = await seedSession(db, { now: FIXED_NOW });
  const mailboxId = await seedMailbox(db, { accountId: s.accountId, address: "me@atelier.example" });

  // THE ORIGINAL being forwarded, with a body and (optionally) one attachment part.
  const orig = await seedMessage(db, {
    accountId: s.accountId, mailboxId, subject: "Q3 plan",
    fromAddress: "lena@atelier.example", date: FIXED_NOW,
    nativeLocator: { folder: "INBOX", ref: "42:7" },
  });
  await seedBody(db, {
    messageId: orig.id,
    text: "Here is the plan.\nRegards, Lena",
    html: opts.origHtml ?? null,
  });
  if (opts.noForward) await db.update(messages).set({ noForward: true });
  if (opts.withAttachment) {
    await db.insert(attachments).values({
      accountId: s.accountId, messageId: orig.id, filename: "plan.pdf",
      contentType: "application/pdf", sizeBytes: 12, partId: "2", inline: false,
    });
  }

  // THE FORWARD COMPOSE — a draft the user addressed, with their own note (or none).
  const [draft] = await db.insert(drafts).values({
    accountId: s.accountId, mailboxId, subject: "Fwd: Q3 plan",
    body: opts.note ?? "Passing this along.",
    ...(opts.noteHtml === undefined ? {} : { html: opts.noteHtml }),
    to: [{ name: null, address: "sam@example.test" }],
    cc: [], bcc: [], status: "draft", createdAt: FIXED_NOW, updatedAt: FIXED_NOW,
  }).returning();

  const ctx: ServiceContext = {
    db: dbFor(db, s.accountId), accountId: s.accountId, userId: s.userId, now: () => FIXED_NOW, requestId: "test-forward",
  };
  return { db, ctx, draftId: draft!.id, originalId: orig.id };
}

describe("forward is assembled server-side", () => {
  it("holds a saved multi-forward when a second session sends without the saved originals", async () => {
    const w = await world();
    const raw = Buffer.from("Subject: The original\r\n\r\nSaved mail.\r\n");
    const file = { filename: "The original.eml", contentType: "message/rfc822", content: raw };
    const forwardSources = [{ id: w.originalId, filename: file.filename, sender: "Workshop", subject: "The original",
      sha256: createHash("sha256").update(raw).digest("hex") }];
    await expect(draftsService.update(w.ctx, w.draftId, {
      forwardSources: Array(SEND_MAX_ATTACHMENT_PARTS + 1).fill(forwardSources[0]),
    })).rejects.toMatchObject({ httpStatus: 400, message: `Select at most ${SEND_MAX_ATTACHMENT_PARTS} messages to forward.` });
    await draftsService.update(w.ctx, w.draftId, { forwardSources });
    expect((await draftsService.get(w.ctx, w.draftId)).forwardSources).toEqual(forwardSources);
    const send = sendSpy();
    await expect(sendService.send(w.ctx, w.draftId, "saved-forward-missing", send))
      .rejects.toMatchObject({ httpStatus: 409 });
    await expect(sendService.send(w.ctx, w.draftId, "saved-forward-wrong", send, {
      attachments: [{ ...file, content: Buffer.from("A different original.") }],
    })).rejects.toMatchObject({ httpStatus: 409 });
    expect(send.delivered).toHaveLength(0);
    expect((await draftsService.get(w.ctx, w.draftId)).status).toBe("draft");
    await expect(sendService.send(w.ctx, w.draftId, "saved-forward-complete", send, { attachments: [file] }))
      .resolves.toMatchObject({ status: "sent" });
    expect(send.delivered[0]?.attachments).toEqual([file]);
  });

  it("REFUSES a no_forward original — the sensitive body never leaves through a quote", async () => {
    const w = await world({ noForward: true });
    const send = sendSpy();
    const fetch = fetchSpy({});

    const err = await sendService
      .send(w.ctx, w.draftId, "fwd-key-1", { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter }, { forwardOf: w.originalId })
      .catch((e: unknown) => e as { httpStatus?: number; message?: string });

    expect((err as { httpStatus?: number }).httpStatus).toBe(403);
    expect((err as { message?: string }).message).toMatch(/can't be forwarded/i);
    // Nothing was sent, and the draft never left `draft`.
    expect(send.delivered).toHaveLength(0);
    const [row] = await w.db.select().from(drafts);
    expect(row!.status).toBe("draft");
    // No reservation survives a refused forward.
    expect(await w.db.select().from(outboundSends)).toHaveLength(0);
  });

  it("SENDS a no_forward original the person confirmed — `forwardConfirmed` after the client's ask", async () => {
    // Forward is always offered (owner, 2026-09-25): the client asks once, naming why the message
    // was flagged, and a confirmed forward proceeds like any other. Unconfirmed stays refused (above).
    const w = await world({ noForward: true });
    const send = sendSpy();
    const fetch = fetchSpy({});
    const res = await sendService.send(
      w.ctx, w.draftId, "fwd-key-confirmed",
      { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter },
      { forwardOf: w.originalId, forwardConfirmed: true },
    );
    expect(res.status).toBe("sent");
    expect(send.delivered).toHaveLength(1);
    expect(send.delivered[0]!.text).toContain("Here is the plan.");
  });

  it("quotes the original and STREAMS its attachment onto the one outgoing message", async () => {
    const w = await world({ withAttachment: true });
    const send = sendSpy();
    const fetch = fetchSpy({ "2": new Uint8Array([0x25, 0x50, 0x44, 0x46]) }); // "%PDF"

    const res = await sendService.send(
      w.ctx, w.draftId, "fwd-key-2",
      { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter },
      { forwardOf: w.originalId },
    );
    expect(res.status).toBe("sent");

    expect(send.delivered).toHaveLength(1);
    const msg = send.delivered[0]!;
    // The user's note, then the quoted original.
    expect(msg.text).toContain("Passing this along.");
    expect(msg.text).toContain("Forwarded message");
    expect(msg.text).toContain("From: lena@atelier.example");
    expect(msg.text).toContain("Here is the plan.");
    // The original's attachment was fetched by its part id and rode the message — bytes intact.
    expect(fetch.asked).toEqual(["2"]);
    expect(msg.attachments).toHaveLength(1);
    expect(Buffer.from(msg.attachments![0]!.content)).toEqual(Buffer.from([0x25, 0x50, 0x44, 0x46]));

    // ZERO AT REST — the streamed bytes are in no table.
    expect(JSON.stringify(await w.db.select().from(drafts)))
      .not.toContain(Buffer.from([0x25, 0x50, 0x44, 0x46]).toString("base64"));
  });

  it("keeps the edited quote in a reopened draft and sends both parts with the original's attachment", async () => {
    const w = await world({ withAttachment: true, noForward: true });
    const send = sendSpy();
    const fetch = fetchSpy({ "2": new Uint8Array([1, 2, 3]) });
    const adapters = { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter };
    const html = '<p>Passing this along.</p><blockquote data-quoted-history="edited"><blockquote><p>Only the summary.</p></blockquote></blockquote>';
    await draftsService.update(w.ctx, w.draftId, { body: "Local fallback", html, forwardOfMessageId: w.originalId });
    const reopened = await draftsService.get(w.ctx, w.draftId);
    await expect(sendService.send(w.ctx, reopened.id, "unconfirmed", adapters)).rejects.toMatchObject({ httpStatus: 403 });
    await sendService.send(w.ctx, reopened.id, "confirmed", adapters, { forwardConfirmed: true });

    expect(reopened.html).toBe(
      '<p style="margin:0">Passing this along.</p><blockquote data-quoted-history="edited">' +
        '<blockquote><p style="margin:0">Only the summary.</p></blockquote></blockquote>',
    );
    expect(reopened.body).not.toContain("Local fallback");
    expect(send.delivered).toHaveLength(1);
    const delivered = send.delivered[0]!;
    expect(delivered.html).toBe(
      '<p style="margin:0">Passing this along.</p><blockquote><p style="margin:0">Only the summary.</p></blockquote>',
    );
    expect(delivered.text).toBe(htmlToPlainText(delivered.html!));
    expect(delivered.text).toContain("Only the summary.");
    expect(delivered.text).not.toContain("Here is the plan.");
    expect(fetch.asked).toEqual(["2"]);
    expect(delivered.attachments?.[0]?.content).toEqual(new Uint8Array([1, 2, 3]));
  });

  it.each([false, true])("keeps the untouched MIME bytes with a typed note (forward: %s)", async (isForward) => {
    const w = await world({
      withAttachment: true, noteHtml: "<p>A note I typed.</p>", note: "A note I typed.",
      origHtml: "<p>Here is the <b>plan</b>.</p>",
    });
    const parentHeader = "<parent" + "@" + "mail.example>";
    const rootHeader = "<root" + "@" + "mail.example>";
    const [thread] = await w.db.insert(threads)
      .values({ accountId: w.ctx.accountId, subject: "Q3 plan", rootMessageIdHeader: rootHeader }).returning();
    await w.db.update(messages).set({ messageIdHeader: parentHeader, threadId: thread!.id })
      .where(eq(messages.id, w.originalId));
    if (!isForward) await w.db.update(drafts).set({ inReplyToMessageId: w.originalId })
      .where(eq(drafts.id, w.draftId));
    const send = sendSpy();
    const fetch = fetchSpy({ "2": new Uint8Array([1, 3, 5, 7]) });
    await sendService.send(w.ctx, w.draftId, "same-message", {
      openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter,
    }, isForward ? { forwardOf: w.originalId } : {});
    const msg = send.delivered[0]!;
    const options = {
      ...outboundToMail(msg, "<outgoing" + "@" + "mail.example>", FIXED_NOW),
      baseBoundary: "same-message-boundary", disableFileAccess: true, disableUrlAccess: true,
    };
    const bytes = await new MailComposer(options).compile().build();
    const parts = await normalizeMime(bytes);
    expect(msg.inReplyTo).toBe(parentHeader);
    expect(msg.references).toBe(rootHeader + " " + parentHeader);
    expect(parts.textBody).toContain("A note I typed.");
    expect(parts.htmlBody).toContain("A note I typed.");
    expect(fetch.asked).toEqual(isForward ? ["2"] : []);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(isForward ? "97ae0433d69f1aa7ebe9e47fb2d5ced7a1ace0b2d6833f5f87e76b9961b7659f" : "0a1e881f81e30a67347a20998e30faa6d5676fb1ea561aca52b96a6338494850");
  });

  /**
   * THE PARTS STREAM IN THE LETTER'S OWN ORDER: the one a person reads and speaks of, and the one
   * `AttachmentsService.listForMessage` lists. The client's optimistic sent copy projects a forward's
   * inherited parts as the first `FORWARD_MAX_PARTS` of that list, so any other order would name a file the
   * recipient never got while omitting one they did, for an original over the cap.
   */
  it("streams the parts in the letter's order, whatever order they were ingested in", async () => {
    const w = await world();
    // Three parts whose order is neither their ids' nor the insertion's.
    const ids = [
      "cccccccc-0000-4000-8000-000000000003",
      "bbbbbbbb-0000-4000-8000-000000000002",
      "aaaaaaaa-0000-4000-8000-000000000001",
    ];
    const partIds = ["10", "2", "9"]; // partId names the MIME position
    for (let i = 0; i < ids.length; i += 1) {
      await w.db.insert(attachments).values({
        id: ids[i]!, accountId: w.ctx.accountId, messageId: w.originalId,
        filename: `f-${partIds[i]}.bin`, contentType: "application/octet-stream",
        sizeBytes: 3, partId: partIds[i]!, inline: false,
      });
    }
    const send = sendSpy();
    const fetch = fetchSpy({ "2": new Uint8Array([2]), "9": new Uint8Array([9]), "10": new Uint8Array([10]) });

    const res = await sendService.send(
      w.ctx, w.draftId, "fwd-key-order",
      { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter },
      { forwardOf: w.originalId },
    );
    expect(res.status).toBe("sent");

    expect(fetch.asked, "the forwarded parts did not stream in the letter's order").toEqual(["2", "9", "10"]);
  });

  it("reuses the up-front minted Message-ID — a forward is still the crash-safe send", async () => {
    const w = await world();
    const send = sendSpy();
    const fetch = fetchSpy({});

    const res = await sendService.send(
      w.ctx, w.draftId, "fwd-key-3",
      { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter },
      { forwardOf: w.originalId },
    );
    expect(res.status).toBe("sent");
    // The delivered id, the reservation's minted id and the finalized providerMessageId are ONE id.
    const [sendRow] = await w.db.select().from(outboundSends);
    expect(send.delivered[0]!.messageId).toBe(sendRow!.mintedMessageId);
    expect(res.providerMessageId).toBe(sendRow!.mintedMessageId);
    expect(sendRow!.status).toBe("sent");
    expect(send.delivered[0]!.messageId).toMatch(/^<.+@.+>$/);
  });
});

/* ══ A NOTE-LESS FORWARD — what the recipient actually reads ════════════════════════════════
 *
 * Reported from real use: *"forwarding a mail enforces a message, a fwd mail must also be able
 * to be sent without a message."* The client's Send lock was one half of that; this is the other,
 * and it is the half that decides what lands in somebody's inbox.
 *
 * `forwardedQuote` prefixes its block with a SEPARATOR — `\n\n` in text, `<br><br><hr>` in html
 * — because it is written to sit under the author's own words. With no author's words there is
 * nothing to separate FROM, so the separator became the first thing in the mail: two blank lines
 * above the forwarded-message banner in text/plain, and a rule floating over nothing in html.
 *
 * So the separator belongs to the JOIN and not to the quote. These assertions are about the FIRST
 * bytes of the message, which is the only place the defect was visible.
 */
describe("a forward sent with no note of its own", () => {
  it("opens ON the forwarded-message banner — no blank lines, no empty first line", async () => {
    const w = await world({ note: "" });
    const send = sendSpy();
    const fetch = fetchSpy({});

    const res = await sendService.send(
      w.ctx, w.draftId, "fwd-key-empty",
      { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter },
      { forwardOf: w.originalId },
    );
    expect(res.status).toBe("sent");
    const msg = send.delivered[0]!;

    // THE CLAIM, stated on the bytes: the text part starts with the banner itself.
    expect(msg.text, "a note-less forward opens with blank lines above the banner")
      .toBe("---------- Forwarded message ----------\n" +
        `From: lena@atelier.example\nDate: ${forwardedDate(FIXED_NOW)}\nSubject: Q3 plan\n\n` +
        "Here is the plan.\nRegards, Lena");
    // …and no html part at all: a plain note-less forward is text/plain, single-part.
    expect(msg.html, "an html part appeared for a plain forward with no note").toBeUndefined();
  });

  it("an EMPTY rich document is no html part at all — the editor's own shape for nothing", async () => {
    // `html: ""` is what `RichEditor` emits for an empty document (`editor.isEmpty ? "" :
    // getHTML()`), and `d.html ? … : null` makes that a PLAIN draft. So the inline dock's
    // note-less forward is single-part text/plain, which is the shape the case above pins.
    const w = await world({ note: "", noteHtml: "" });
    const send = sendSpy();
    const fetch = fetchSpy({});

    await sendService.send(
      w.ctx, w.draftId, "fwd-key-empty-rich",
      { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter },
      { forwardOf: w.originalId },
    );
    const msg = send.delivered[0]!;
    expect(msg.html, "an empty rich document produced an html part").toBeUndefined();
    expect(msg.text!.startsWith("---------- Forwarded message ----------")).toBe(true);
  });

  it("a note-less forward that DOES carry markup opens on the banner — no rule over nothing", async () => {
    /**
     * The html arm of the same join, and it is reachable: `PUT /drafts/:id` with html alone
     * DERIVES the plain body from it (`DraftsService.richBody`), so an empty paragraph is a row
     * with `body: ""` and non-empty `html`. The old quote baked `<br><br><hr>` into its own head,
     * which put two line breaks and a horizontal rule at the very top of the message.
     *
     * Asserted on the html's first bytes, and on the ABSENCE of the separator anywhere before the
     * banner — a substring check alone would pass with the rule still in front of it.
     */
    const w = await world({ note: "", noteHtml: "<p></p>", origHtml: "<p>Here is the <b>plan</b>.</p>" });
    const send = sendSpy();
    const fetch = fetchSpy({});

    await sendService.send(
      w.ctx, w.draftId, "fwd-key-empty-markup",
      { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter },
      { forwardOf: w.originalId },
    );
    const msg = send.delivered[0]!;
    expect(msg.html, "a note-less rich forward lost its html part entirely").toBeTruthy();
    const beforeBanner = msg.html!.slice(0, msg.html!.indexOf("<div>---------- Forwarded message"));
    expect(beforeBanner, "the note-and-quote separator stands above a note that is not there")
      .not.toContain("<hr>");
    expect(beforeBanner).not.toContain("<br>");
    // The text part agrees: one emptiness, both parts.
    expect(msg.text!.startsWith("---------- Forwarded message ----------")).toBe(true);
  });

  it("a note-less forward with markup in the note field still opens on the note, then the rule", async () => {
    // The guard's other direction: when there IS a note, the separator must still be there —
    // this is the assertion that goes red if the join drops the separator unconditionally.
    const w = await world({ note: "Passing this along.", noteHtml: "<p>Passing this <b>along</b>.</p>" });
    const send = sendSpy();
    const fetch = fetchSpy({});

    await sendService.send(
      w.ctx, w.draftId, "fwd-key-rich-note",
      { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter },
      { forwardOf: w.originalId },
    );
    const msg = send.delivered[0]!;
    expect(msg.text).toBe("Passing this along.\n\n---------- Forwarded message ----------\n" +
      `From: lena@atelier.example\nDate: ${forwardedDate(FIXED_NOW)}\nSubject: Q3 plan\n\n` +
      "Here is the plan.\nRegards, Lena");
    expect(msg.html!.startsWith("<p>Passing this <b>along</b>.</p><br><br><hr>")).toBe(true);
  });

  /**
   * THE QUOTED DATE IS THE SENDER'S: both parts named the original's date as a raw
   * UTC instant. With the sender's zone and locale it reads as they read it, in either part; the
   * zone's name rides with it, since the recipient may be elsewhere. Watched red: `forwardedQuote`
   * back on `toISOString()`, and the call dropping the input's clock.
   */
  it("names the original's date in the sender's zone and language, in the text and the html", async () => {
    const w = await world({ note: "", noteHtml: "<p></p>", origHtml: "<p>Here is the plan.</p>" });
    await w.db.update(messages).set({ date: new Date("2026-09-26T06:00:06.000Z") }).where(eq(messages.id, w.originalId));
    const send = sendSpy();
    await sendService.send(
      w.ctx, w.draftId, "fwd-key-clock",
      { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetchSpy({}).openFetchAdapter },
      { forwardOf: w.originalId, forwardZone: "Europe/Zurich", forwardLocale: "de-CH" },
    );
    const msg = send.delivered[0]!;
    const line = /^Date: (.*)$/m.exec(msg.text!)?.[1] ?? "";
    expect(line, "the text part still carries a machine timestamp").not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    // 06:00 UTC is 08:00 in Zurich in September; the weekday and month are German.
    expect(line).toContain("08:00");
    expect(line).toMatch(/^Sa/);
    expect(line).toContain("2026");
    expect(msg.html, "the html part names a different date than the text part").toContain(`<div>Date: ${line}</div>`);
  });

  it("an unstated clock reads in UTC and English — never the ISO instant", async () => {
    const w = await world({ note: "" });
    const send = sendSpy();
    await sendService.send(
      w.ctx, w.draftId, "fwd-key-noclock",
      { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetchSpy({}).openFetchAdapter },
      { forwardOf: w.originalId },
    );
    const line = /^Date: (.*)$/m.exec(send.delivered[0]!.text!)?.[1] ?? "";
    expect(line).not.toContain(FIXED_NOW.toISOString());
    expect(line).toContain("12:00");
    expect(line).toContain("UTC");
  });

  it("a WHITESPACE-ONLY note counts as no note — the same emptiness the Send lock allows", async () => {
    // `canSend` exempts `body.trim() === ""`, so the two halves must agree on what empty means:
    // a note of spaces and newlines would otherwise ship as blank lines above the banner.
    const w = await world({ note: "  \n\t " });
    const send = sendSpy();
    const fetch = fetchSpy({});

    await sendService.send(
      w.ctx, w.draftId, "fwd-key-ws",
      { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter },
      { forwardOf: w.originalId },
    );
    expect(send.delivered[0]!.text!.startsWith("---------- Forwarded message ----------")).toBe(true);
  });
});

/**
 * A FORWARD THREADS LIKE A REPLY — RFC 5322 §3.6.4 off the ORIGINAL. Without these two headers the
 * forward leaves as a conversation of its own: its history shows nothing, and a recipient's answer
 * lands beside the original instead of under it. Same chain rule as the reply (root + parent,
 * oldest first, no repeat), from the same lookup. Mutation watched red: make the parent id read
 * `d.inReplyToMessageId` alone again — every case here but the last loses both headers.
 */
describe("a forward carries In-Reply-To and References off the original", () => {
  async function forwardOf(opts: { root: string | null; header: string | null }) {
    const w = await world();
    let threadId: string | null = null;
    if (opts.root !== null) {
      const [th] = await w.db.insert(threads)
        .values({ accountId: w.ctx.accountId, subject: "Q3 plan", rootMessageIdHeader: opts.root })
        .returning();
      threadId = th!.id;
    }
    await w.db.update(messages)
      .set({ messageIdHeader: opts.header, ...(threadId ? { threadId } : {}) })
      .where(eq(messages.id, w.originalId));
    const send = sendSpy();
    const fetch = fetchSpy({});
    await sendService.send(
      w.ctx, w.draftId, "fwd-thread-" + opts.root + opts.header,
      { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter },
      { forwardOf: w.originalId },
    );
    expect(send.delivered).toHaveLength(1);
    return send.delivered[0]!;
  }

  it("names the original as parent and leads the chain with the original's thread root", async () => {
    const msg = await forwardOf({ root: "<root@a.invalid>", header: "<orig@a.invalid>" });
    expect(msg.inReplyTo).toBe("<orig@a.invalid>");
    // The References chain is exactly the original's chain plus the original — order asserted.
    expect(msg.references).toBe("<root@a.invalid> <orig@a.invalid>");
  });

  it("does not repeat one id when the original IS the conversation's root", async () => {
    const msg = await forwardOf({ root: "<orig@a.invalid>", header: "<orig@a.invalid>" });
    expect(msg.inReplyTo).toBe("<orig@a.invalid>");
    expect(msg.references).toBe("<orig@a.invalid>");
  });

  it("falls back to the original alone when it has no thread root", async () => {
    const msg = await forwardOf({ root: null, header: "<orig@a.invalid>" });
    expect(msg.references).toBe("<orig@a.invalid>");
  });

  it("invents nothing for an original that carries no Message-ID", async () => {
    const msg = await forwardOf({ root: null, header: null });
    expect(msg.inReplyTo).toBeUndefined();
    expect(msg.references).toBeUndefined();
  });
});

/**
 * THE ORIGINAL MUST BE LOADABLE, AND AN HTML-ONLY ONE IS CARRIED IN BOTH PARTS. Measured
 * 2026-09-21: an HTML-only original (stored text "") forwarded with a text/plain part holding the
 * banner and headers and none of the original's words; a body the store never held would have
 * quoted "" — the note alone, read as "nothing was forwarded". The send refuses that shape and
 * derives the plain part from the html when the stored text is empty.
 * Mutations watched red (kit/mutate/mutation-control.sh): drop `|| body.withheld !== null` from
 * `unloadable` (the marked-with-stub case); replace the `plain` derivation with `originalText`.
 */
describe("a forward whose original cannot be loaded is refused; an html-only one is carried whole", () => {
  type Refusal = { httpStatus?: number; code?: string; message?: string };
  async function refused(w: Awaited<ReturnType<typeof world>>): Promise<Refusal> {
    const send = sendSpy();
    const fetch = fetchSpy({});
    const err: Refusal = await sendService
      .send(w.ctx, w.draftId, `fwd-key-${crypto.randomUUID()}`, { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter }, { forwardOf: w.originalId })
      .then(() => ({}), (e: unknown) => e as Refusal);
    expect(send.delivered, "nothing may leave for an unloadable original").toHaveLength(0);
    const [row] = await w.db.select().from(drafts);
    expect(row!.status).toBe("draft");
    expect(await w.db.select().from(outboundSends)).toHaveLength(0);
    return err;
  }

  it("REFUSES an original with no stored body — the snippet-only row would quote nothing", async () => {
    const w = await world();
    await w.db.delete(messageBodies).where(eq(messageBodies.messageId, w.originalId));
    const err = await refused(w);
    expect(err.httpStatus).toBe(409);
    expect(err.code).toBe("forward_original_unavailable");
    expect(err.message).toBe("The original could not be loaded, so it was not forwarded.");
  });

  it("REFUSES a policy-emptied original when its mailbox cannot be read whole — the marker, not the stub, decides", async () => {
    const w = await world();
    // Marker set WITH a text stub left standing: the storage cap writes "" today, but this row
    // gives the marker arm its own hole to fall through — without it the emptiness arm covers
    // the case and a dropped marker check reads green (measured, mutation 2026-09-21).
    await w.db.update(messageBodies)
      .set({ text: "a preview stub the policy left behind", html: null, withheldReason: "storage_cap" })
      .where(eq(messageBodies.messageId, w.originalId));
    // The fetch spy has no `fetchRaw`: the words live only in the mailbox, so the send refuses
    // after the reservation (row `failed`), and the stub is never quoted as the original.
    const send = sendSpy();
    const fetch = fetchSpy({});
    const err: Refusal = await sendService
      .send(w.ctx, w.draftId, "fwd-key-stub", { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter }, { forwardOf: w.originalId })
      .then(() => ({}), (e: unknown) => e as Refusal);
    expect(send.delivered).toHaveLength(0);
    expect(err.httpStatus).toBe(409);
    expect(err.code).toBe("forward_original_unavailable");
    const [row] = await w.db.select().from(outboundSends);
    expect(row!.status).toBe("failed");
    const [d] = await w.db.select().from(drafts);
    expect(d!.status).toBe("draft");
  });

  it("REFUSES a body row with neither text nor html — an empty quote is the same empty mail", async () => {
    const w = await world();
    await w.db.update(messageBodies).set({ text: "   ", html: "" }).where(eq(messageBodies.messageId, w.originalId));
    const err = await refused(w);
    expect(err.code).toBe("forward_original_unavailable");
  });

  it("an HTML-ONLY original is quoted in the text part too — derived from the html, never blank", async () => {
    const w = await world({
      noteHtml: "<p>Passing this along.</p>",
      origHtml: "<div><p>Quarterly <b>numbers</b> attached.</p><p>Regards,<br>Lena</p></div>",
    });
    await w.db.update(messageBodies).set({ text: "" }).where(eq(messageBodies.messageId, w.originalId));
    const send = sendSpy();
    const fetch = fetchSpy({});
    const res = await sendService.send(
      w.ctx, w.draftId, "fwd-key-html-only",
      { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter },
      { forwardOf: w.originalId },
    );
    expect(res.status).toBe("sent");
    const msg = send.delivered[0]!;
    // The plain alternative carries the original's words below the banner …
    const afterBanner = msg.text.split("---------- Forwarded message ----------")[1] ?? "";
    expect(afterBanner).toContain("Quarterly numbers attached.");
    expect(afterBanner).toContain("Lena");
    // … and the html part quotes the sanitized original inside the blockquote.
    expect(msg.html).toContain("<blockquote>");
    expect(msg.html).toContain("Quarterly <b>numbers</b> attached.");
  });

  // Stored by ingest, or stored blank before the words and filled later from the stored html.
  it.each(["ingest", "backfill"] as const)("a plain forward of a letter whose stored text is its html's words keeps the link targets (%s)", async (by) => {
    const parsed = await normalizeMime(["Message-ID: <invite@meet.example>", "From: Meet <no-reply@meet.example>", "Subject: Invite",
      "MIME-Version: 1.0", 'Content-Type: multipart/related; boundary="R"', "", "--R", "Content-Type: text/html; charset=utf-8", "",
      '<p>You are invited.</p><p><a href="https://meet.example/j/9876543210">Join the meeting</a></p><img src="cid:logo@x">',
      "--R", "Content-Type: image/png", "Content-ID: <logo@x>", "Content-Transfer-Encoding: base64", "", "iVBORw0KGgo=", "--R--", ""].join("\r\n"));
    expect(parsed.textBody).toBe("You are invited.\n\nJoin the meeting");
    const storedHtml = prepareHtmlForStorage(parsed.htmlBody);
    const text = by === "ingest" ? parsed.textBody : textFromHtml("", storedHtml);
    expect(text).toBe(parsed.textBody);
    const w = await world({ note: "See below." });
    await w.db.update(messageBodies).set({ text, html: storedHtml })
      .where(eq(messageBodies.messageId, w.originalId));
    const send = sendSpy();
    const fetch = fetchSpy({});
    await sendService.send(w.ctx, w.draftId, "fwd-key-words", { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter },
      { forwardOf: w.originalId });
    const msg = send.delivered[0]!;
    // An html original keeps an html part under a plain note; the picture's part is not on this send.
    expect(msg.html).toContain('href="https://meet.example/j/9876543210"');
    expect(msg.html!.startsWith("See below.<br><br><hr>")).toBe(true);
    expect(msg.html).not.toContain("<img");
    expect(msg.text).toContain("Join the meeting (https://meet.example/j/9876543210)");
  });

  it("an html-only original with a long newline run in a <pre> forwards in linear time", async () => {
    const w = await world({ origHtml: `<pre>a${"\n".repeat(100_000)}b</pre>` });
    await w.db.update(messageBodies).set({ text: "" }).where(eq(messageBodies.messageId, w.originalId));
    const send = sendSpy();
    const fetch = fetchSpy({});
    const started = performance.now();
    const res = await sendService.send(w.ctx, w.draftId, "fwd-key-newlines", { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter },
      { forwardOf: w.originalId });
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(res.status).toBe("sent");
    expect(send.delivered[0]!.text).toContain(`a${"\n".repeat(100_000)}b`);
  });

  it("an html-only original nesting thousands of quotes forwards a text part linear in its size", async () => {
    const origHtml = `${"<blockquote>".repeat(3_000)}<pre>${"x\n".repeat(100_000)}</pre>`;
    const w = await world({ origHtml });
    await w.db.update(messageBodies).set({ text: "" }).where(eq(messageBodies.messageId, w.originalId));
    const send = sendSpy();
    const fetch = fetchSpy({});
    const started = performance.now();
    const res = await sendService.send(w.ctx, w.draftId, "fwd-key-deep-quotes", { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter },
      { forwardOf: w.originalId });
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(res.status).toBe("sent");
    expect(send.delivered[0]!.text.length).toBeLessThan(40 * origHtml.length);
    expect(send.delivered[0]!.text).toContain(`${"> ".repeat(32)}x\n`);
  });
});

/**
 * THE ORIGINAL IS WHAT ITS MAILBOX HOLDS (FIX-026, measured 2026-09-29 on the web at 390 px and the
 * phone). Two shapes answered 409 `forward_original_unavailable` while the original was readable:
 * an original whose content is ONLY attachments (a scan, a photo, a letter attached as a file) and
 * a body the store let go (`storage_cap`, `junk_filed`). The first forwards from its stored parts;
 * the second reads its words from the original's own mailbox at send and stores nothing.
 */
describe("a forward is refused only when neither its words nor its files can be read", () => {
  const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  /** An original as raw MIME — the bytes the fake mailbox serves to `fetchRaw`. */
  const RAW_TEXT_HTML_PDF = [
    "From: Lena <lena@atelier.example>", "To: me@atelier.example", "Subject: Q3 plan",
    "Date: Tue, 01 Sep 2026 08:00:00 +0000", "Message-ID: <q3@atelier.example>", "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="M"', "", "--M",
    'Content-Type: multipart/alternative; boundary="A"', "", "--A",
    "Content-Type: text/plain; charset=utf-8", "", "Here is the plan.", "Regards, Lena", "--A",
    "Content-Type: text/html; charset=utf-8", "",
    '<p>Here is the <b>plan</b>.</p><p><img alt="dot" src="data:image/png;base64,iVBORw0KGgo="></p><p>Regards, Lena</p>',
    "--A--", "--M",
    'Content-Type: application/pdf; name="plan.pdf"', 'Content-Disposition: attachment; filename="plan.pdf"',
    "Content-Transfer-Encoding: base64", "", Buffer.from(PDF).toString("base64"), "--M--", "",
  ].join("\r\n");

  type Opened = { mailboxId: string };
  interface FakeMailbox {
    openFetchAdapter: OpenAdapter;
    opened: Opened[];
    parts: Array<{ ref: string; partId: string | null }>;
    raws: Array<{ ref: string; maxBytes: number | undefined }>;
  }
  /** A mailbox that serves parts by id and, when `raw` is given, the whole message through `fetchRaw`. */
  function fakeMailbox(opts: {
    parts?: Record<string, { filename: string; contentType: string; body: Uint8Array }>;
    raw?: string | ((ref: string) => Promise<Uint8Array>);
  }): FakeMailbox {
    const f: FakeMailbox = { opened: [], parts: [], raws: [], openFetchAdapter: async () => { throw new Error("unset"); } };
    f.openFetchAdapter = async (mailboxId: string): Promise<AttachmentAdapter> => {
      f.opened.push({ mailboxId });
      const adapter: AttachmentAdapter = {
        async fetchPart(loc, partId) {
          f.parts.push({ ref: loc.ref, partId });
          const p = opts.parts?.[partId ?? "1"];
          if (!p) throw new Error(`no part ${partId}`);
          return { contentType: p.contentType, filename: p.filename, body: p.body };
        },
        async close() { /* nothing */ },
      };
      if (opts.raw !== undefined) {
        const raw = opts.raw;
        adapter.fetchRaw = async (loc, o) => {
          f.raws.push({ ref: loc.ref, maxBytes: o?.maxBytes });
          return typeof raw === "string" ? new Uint8Array(Buffer.from(raw)) : raw(loc.ref);
        };
      }
      return adapter;
    };
    return f;
  }

  /** Two mailboxes (X holds the original, Y can be the From), the original with the given parts. */
  async function world2(opts: {
    text?: string; html?: string | null;
    parts?: Array<{ partId: string; filename: string; contentType: string; inline?: boolean; contentId?: string }>;
    fromY?: boolean; note?: string; noteHtml?: string;
  }) {
    const { db } = await makeDeps(FIXED_NOW);
    const s = await seedSession(db, { now: FIXED_NOW });
    const mbX = await seedMailbox(db, { accountId: s.accountId, address: "x@atelier.example" });
    const mbY = await seedMailbox(db, { accountId: s.accountId, address: "y@atelier.example" });
    const orig = await seedMessage(db, {
      accountId: s.accountId, mailboxId: mbX, subject: "Q3 plan",
      fromAddress: "lena@atelier.example", date: FIXED_NOW, nativeLocator: { folder: "INBOX", ref: "12:7" },
    });
    await seedBody(db, { messageId: orig.id, text: opts.text ?? "", html: opts.html ?? null });
    for (const p of opts.parts ?? []) {
      await db.insert(attachments).values({
        accountId: s.accountId, messageId: orig.id, filename: p.filename, contentType: p.contentType,
        sizeBytes: 8, partId: p.partId, inline: p.inline ?? false, contentId: p.contentId ?? null,
      });
    }
    const [draft] = await db.insert(drafts).values({
      accountId: s.accountId, mailboxId: opts.fromY ? mbY : mbX, subject: "Fwd: Q3 plan",
      body: opts.note ?? "", ...(opts.noteHtml === undefined ? {} : { html: opts.noteHtml }),
      to: [{ name: null, address: "sam@example.test" }],
      cc: [], bcc: [], status: "draft", createdAt: FIXED_NOW, updatedAt: FIXED_NOW,
    }).returning();
    const ctx: ServiceContext = { db: dbFor(db, s.accountId), accountId: s.accountId, userId: s.userId, now: () => FIXED_NOW, requestId: "test-fwd-orig" };
    return { db, ctx, mbX, mbY, draftId: draft!.id, originalId: orig.id };
  }
  type World2 = Awaited<ReturnType<typeof world2>>;

  async function husk(w: World2, reason: "storage_cap" | "junk_filed" | "expunged" | "too_large") {
    // A stub is left standing: the marker, not emptiness, decides whether stored words are read.
    await w.db.update(messageBodies).set({ text: "a stub the policy left behind", html: null, withheldReason: reason })
      .where(eq(messageBodies.messageId, w.originalId));
  }
  function smtpSpy() {
    const spy = { sent: [] as OutboundMessage[], probed: [] as string[],
      openSendAdapter: async (): Promise<SendAdapter> => ({
        async send(msg: OutboundMessage) { spy.sent.push(msg); return { providerMessageId: msg.messageId ?? "<none>" }; },
        async messageInSent(id: string) { spy.probed.push(id); return false; },
        async close() { /* nothing */ },
      }) };
    return spy;
  }
  async function forwardIt(w: World2, mb: FakeMailbox, key = `k-${crypto.randomUUID()}`) {
    const smtp = smtpSpy();
    const out = await sendService.send(
      w.ctx, w.draftId, key, { openSendAdapter: smtp.openSendAdapter, openFetchAdapter: mb.openFetchAdapter },
      { forwardOf: w.originalId },
    ).then((r) => ({ ok: r, err: null as null | { httpStatus?: number; code?: string } }),
      (e: unknown) => ({ ok: null, err: e as { httpStatus?: number; code?: string } }));
    return { ...out, smtp };
  }
  async function storedState(w: World2) {
    const [b] = await w.db.select({ text: messageBodies.text, html: messageBodies.html, withheld: messageBodies.withheldReason })
      .from(messageBodies).where(eq(messageBodies.messageId, w.originalId));
    const storage = await w.db.select().from(accountStorage);
    return JSON.stringify({ b, storage });
  }
  const PARTS = {
    "2": { filename: "scan.pdf", contentType: "application/pdf", body: PDF },
    "3": { filename: "photo.png", contentType: "image/png", body: PNG },
    "4": { filename: "inner.eml", contentType: "message/rfc822", body: new Uint8Array(Buffer.from("Subject: inner\r\n\r\nInner text.\r\n")) },
  };

  // ── an original whose content is only its attachments ─────────────────────────────────
  for (const shape of [
    { name: "a PDF only", parts: [{ partId: "2", filename: "scan.pdf", contentType: "application/pdf" }], files: ["scan.pdf"] },
    { name: "an inline photo only", parts: [{ partId: "3", filename: "photo.png", contentType: "image/png", inline: true, contentId: "<p1@x>" }], files: ["photo.png"] },
    { name: "a letter attached as a file only", parts: [{ partId: "4", filename: "inner.eml", contentType: "message/rfc822" }], files: ["inner.eml"] },
  ]) {
    it(`SENDS ${shape.name}: the banner, every part, read from the ORIGINAL's mailbox`, async () => {
      const w = await world2({ parts: shape.parts });
      const mb = fakeMailbox({ parts: PARTS });
      const r = await forwardIt(w, mb);
      expect(r.err).toBeNull();
      expect(r.ok!.status).toBe("sent");
      const msg = r.smtp.sent[0]!;
      expect(msg.text).toContain("---------- Forwarded message ----------");
      expect(msg.text).toContain("Subject: Q3 plan");
      expect(msg.attachments?.map((a) => a.filename)).toEqual(shape.files);
      expect(mb.opened).toEqual([{ mailboxId: w.mbX }]);
      expect(mb.raws).toEqual([]);
    });
  }

  it("From Y, original in X: the parts are read from X — the original's mailbox, never the draft's", async () => {
    const w = await world2({ text: "Here is the plan.", parts: [{ partId: "2", filename: "scan.pdf", contentType: "application/pdf" }], fromY: true });
    const mb = fakeMailbox({ parts: PARTS });
    const r = await forwardIt(w, mb);
    expect(r.ok!.status).toBe("sent");
    expect(r.smtp.sent[0]!.from).toBe("y@atelier.example");
    expect(r.smtp.sent[0]!.attachments?.map((a) => a.filename)).toEqual(["scan.pdf"]);
    expect(mb.opened).toEqual([{ mailboxId: w.mbX }]);
  });

  // ── the words of a husked body come from the mailbox, and the wire equals the unhusked one ──
  for (const reason of ["storage_cap", "junk_filed"] as const) {
    it(`SENDS a ${reason} husk with the words read from the mailbox — the same wire as never husked, nothing stored`, async () => {
      const parsed = await normalizeMime(RAW_TEXT_HTML_PDF);
      const stored = { text: parsed.textBody, html: prepareHtmlForStorage(parsed.htmlBody) };
      const part = [{ partId: "2", filename: "plan.pdf", contentType: "application/pdf" }];
      const pdfPart = { "2": { filename: "plan.pdf", contentType: "application/pdf", body: PDF } };
      // A RICH note, so the html part carries the quote and the stored-html shape is on the wire.
      const note = "Passing this along.";
      const noteHtml = "<p>Passing this along.</p>";

      const plain = await world2({ ...stored, parts: part, note, noteHtml });
      const plainMb = fakeMailbox({ parts: pdfPart });
      const a = await forwardIt(plain, plainMb);
      expect(a.ok!.status).toBe("sent");

      const w = await world2({ ...stored, parts: part, note, noteHtml });
      await husk(w, reason);
      const before = await storedState(w);
      const mb = fakeMailbox({ parts: pdfPart, raw: RAW_TEXT_HTML_PDF });
      const b = await forwardIt(w, mb);
      expect(b.err).toBeNull();
      expect(b.ok!.status).toBe("sent");

      const wa = a.smtp.sent[0]!, wb = b.smtp.sent[0]!;
      expect(wb.text).toBe(wa.text);
      expect(wb.html).toBe(wa.html);
      expect(wa.html).toContain("<b>plan</b>");
      expect(wa.html).not.toContain("data:image/png");
      expect(wb.attachments?.map((x) => [x.filename, Buffer.from(x.content).toString("hex")]))
        .toEqual(wa.attachments?.map((x) => [x.filename, Buffer.from(x.content).toString("hex")]));
      expect(wb.text).toContain("Here is the plan.");
      expect(wb.text).not.toContain("a stub the policy left behind");
      expect(mb.raws).toEqual([{ ref: "12:7", maxBytes: FORWARD_MAX_RAW_BYTES }]);
      expect(mb.opened).toEqual([{ mailboxId: w.mbX }]);
      expect(await storedState(w)).toBe(before);
    });
  }

  it("an original html past the stored cap: the husked quote is the one the store would have held", async () => {
    // The outbound sanitizer admits no img, so a data: URI never reaches the wire; the cap does.
    const big = "<p>" + "Quarterly figures, line by line. ".repeat(9000) + "</p>";
    const raw = RAW_TEXT_HTML_PDF.replace(/<p>Here is the <b>plan<\/b>.*?<p>Regards, Lena<\/p>/, big);
    const parsed = await normalizeMime(raw);
    expect(Buffer.byteLength(parsed.htmlBody ?? "", "utf8")).toBeGreaterThan(STORED_HTML_CAP_BYTES);
    const stored = { text: parsed.textBody, html: prepareHtmlForStorage(parsed.htmlBody) };
    const noteHtml = "<p>See below.</p>";
    const plain = await world2({ ...stored, parts: [], note: "See below.", noteHtml });
    const a = await forwardIt(plain, fakeMailbox({}));
    const w = await world2({ ...stored, parts: [], note: "See below.", noteHtml });
    await husk(w, "storage_cap");
    const b = await forwardIt(w, fakeMailbox({ raw }));
    expect(b.ok!.status).toBe("sent");
    expect(b.smtp.sent[0]!.html).toBe(a.smtp.sent[0]!.html);
    expect(b.smtp.sent[0]!.text).toBe(a.smtp.sent[0]!.text);
  });

  it("a RICH note over a husk: the html half is joined from the mailbox's words too", async () => {
    const parsed = await normalizeMime(RAW_TEXT_HTML_PDF);
    const w = await world2({ text: parsed.textBody, html: prepareHtmlForStorage(parsed.htmlBody), parts: [] });
    await w.db.update(drafts).set({ body: "See below.", html: "<p>See below.</p>" }).where(eq(drafts.id, w.draftId));
    await husk(w, "storage_cap");
    const r = await forwardIt(w, fakeMailbox({ raw: RAW_TEXT_HTML_PDF }));
    expect(r.ok!.status).toBe("sent");
    expect(r.smtp.sent[0]!.html).toContain("<p>See below.</p>");
    expect(r.smtp.sent[0]!.html).toContain("<blockquote>");
    expect(r.smtp.sent[0]!.html).toContain("<b>plan</b>");
  });

  // ── 7b: what still refuses ──────────────────────────────────────────────────────────────
  async function refusedBefore(w: World2, mb: FakeMailbox) {
    const r = await forwardIt(w, mb);
    expect(r.err?.httpStatus).toBe(409);
    expect(r.err?.code).toBe("forward_original_unavailable");
    expect(r.smtp.sent).toEqual([]);
    expect(r.smtp.probed).toEqual([]);
    const [d] = await w.db.select().from(drafts).where(eq(drafts.id, w.draftId));
    expect(d!.status).toBe("draft");
    return r;
  }
  it("REFUSES empty words with zero parts — nothing to forward", async () => {
    const w = await world2({ text: "  ", html: "" });
    await refusedBefore(w, fakeMailbox({ raw: RAW_TEXT_HTML_PDF }));
    expect(await w.db.select().from(outboundSends)).toHaveLength(0);
  });
  it("REFUSES no body row, even with parts", async () => {
    const w = await world2({ parts: [{ partId: "2", filename: "scan.pdf", contentType: "application/pdf" }] });
    await w.db.delete(messageBodies).where(eq(messageBodies.messageId, w.originalId));
    await refusedBefore(w, fakeMailbox({ parts: PARTS, raw: RAW_TEXT_HTML_PDF }));
    expect(await w.db.select().from(outboundSends)).toHaveLength(0);
  });
  for (const reason of ["expunged", "too_large"] as const) {
    it(`REFUSES a ${reason} husk — the mailbox is not asked`, async () => {
      const w = await world2({ text: "x", parts: [{ partId: "2", filename: "scan.pdf", contentType: "application/pdf" }] });
      await husk(w, reason);
      const mb = fakeMailbox({ parts: PARTS, raw: RAW_TEXT_HTML_PDF });
      await refusedBefore(w, mb);
      expect(mb.opened).toEqual([]);
      expect(await w.db.select().from(outboundSends)).toHaveLength(0);
    });
  }
  it("REFUSES a husk when the mailbox adapter cannot read a whole message — never a parts-only send", async () => {
    const w = await world2({ text: "x", parts: [{ partId: "2", filename: "scan.pdf", contentType: "application/pdf" }] });
    await husk(w, "storage_cap");
    const mb = fakeMailbox({ parts: PARTS });
    await refusedBefore(w, mb);
    expect(mb.parts).toEqual([]);
    const [row] = await w.db.select().from(outboundSends).where(eq(outboundSends.draftId, w.draftId));
    expect(row!.status).toBe("failed");
  });

  it("REFUSES an attachment-only original when the host supplies no mailbox reader — never the banner without its files", async () => {
    const w = await world2({ parts: [{ partId: "2", filename: "scan.pdf", contentType: "application/pdf" }] });
    const smtp = smtpSpy();
    const err = await sendService.send(w.ctx, w.draftId, "k-no-reader", { openSendAdapter: smtp.openSendAdapter }, { forwardOf: w.originalId })
      .then(() => null, (e: unknown) => e as { httpStatus?: number; code?: string });
    expect(err?.httpStatus).toBe(409);
    expect(err?.code).toBe("forward_original_unavailable");
    expect(smtp.sent).toEqual([]);
    const [row] = await w.db.select().from(outboundSends).where(eq(outboundSends.draftId, w.draftId));
    expect(row!.status).toBe("failed");
  });

  // ── 7d: failures after the reservation ──────────────────────────────────────────────────
  async function failedAfter(w: World2, mb: FakeMailbox, status: number, code: string) {
    const r = await forwardIt(w, mb);
    expect(r.err?.httpStatus).toBe(status);
    expect(r.err?.code).toBe(code);
    expect(r.smtp.sent).toEqual([]);
    const [row] = await w.db.select().from(outboundSends).where(eq(outboundSends.draftId, w.draftId));
    expect(row!.status).toBe("failed");
    const [d] = await w.db.select().from(drafts).where(eq(drafts.id, w.draftId));
    expect(d!.status).toBe("draft");
    return r;
  }
  const huskedWithPdf = async () => {
    const w = await world2({ text: "x", parts: [{ partId: "2", filename: "plan.pdf", contentType: "application/pdf" }] });
    await husk(w, "storage_cap");
    return w;
  };
  it("the original gone and the mirror not caught up: forward_source_moved, one read", async () => {
    const w = await huskedWithPdf();
    const mb = fakeMailbox({ parts: PARTS, raw: async (ref) => { throw new MessageGoneError({ folder: "INBOX", ref }); } });
    await failedAfter(w, mb, 409, "forward_source_moved");
    expect(mb.raws.map((r) => r.ref)).toEqual(["12:7"]);
  });
  it("the original moved and the mirror repointed: ONE retry, then the parts on the same locator", async () => {
    const w = await huskedWithPdf();
    const mb = fakeMailbox({
      parts: { "2": { filename: "plan.pdf", contentType: "application/pdf", body: PDF } },
      raw: async (ref) => {
        if (ref === "12:7") {
          await w.db.update(messages).set({ nativeLocator: { folder: "Archive", ref: "19:3" } }).where(eq(messages.id, w.originalId));
          throw new MessageGoneError({ folder: "INBOX", ref });
        }
        return new Uint8Array(Buffer.from(RAW_TEXT_HTML_PDF));
      },
    });
    const r = await forwardIt(w, mb);
    expect(r.ok!.status).toBe("sent");
    expect(mb.raws.map((x) => x.ref)).toEqual(["12:7", "19:3"]);
    expect(mb.parts).toEqual([{ ref: "19:3", partId: "2" }]);
    expect(r.smtp.sent[0]!.text).toContain("Here is the plan.");
  });
  it("a whole message over the ceiling: 413, never a words-dropped send", async () => {
    const w = await huskedWithPdf();
    const mb = fakeMailbox({ parts: PARTS, raw: async (ref) => { throw new RawMessageTooLargeError({ folder: "INBOX", ref }, FORWARD_MAX_RAW_BYTES, FORWARD_MAX_RAW_BYTES + 1); } });
    await failedAfter(w, mb, 413, "payload_too_large");
    expect(mb.parts).toEqual([]);
  });
  it("any other read failure: 409 forward_original_unavailable", async () => {
    const w = await huskedWithPdf();
    const mb = fakeMailbox({ parts: PARTS, raw: async () => { throw new Error("the driver said something unexpected"); } });
    await failedAfter(w, mb, 409, "forward_original_unavailable");
    expect(mb.parts).toEqual([]);
  });
});

/**
 * THE PARTS THE PERSON KEPT (`forwardParts`). Absent: every part, as before. Present: exactly the
 * named parts, selected only among the original's own rows; a name that is not one of them refuses
 * before anything is reserved, and never reaches the fetch.
 */
describe("a forwarded letter's inline pictures stay in place in the quote", () => {
  const PIC = "dddddddd-0000-4000-8000-000000000004";
  type Note = { note: string; noteHtml?: string };
  const RICH: Note = { note: "See the photo.", noteHtml: "<p>See the photo.</p>" };
  async function pictured(n: Note = RICH) {
    const w = await world({
      ...n,
      origHtml: '<p>Before</p><img src="cid:photo@x" alt="Photo" width="320"><p>After</p>'
        + '<img src="cid:gone@x" alt="Not sent"><img src="https://tracker.example/p.gif">',
    });
    await w.db.insert(attachments).values({
      id: PIC, accountId: w.ctx.accountId, messageId: w.originalId, filename: "photo.png",
      contentType: "image/png", sizeBytes: 3, partId: "2", inline: true, contentId: "<photo@x>",
    });
    return { w, send: sendSpy(), fetch: fetchSpy({ "2": new Uint8Array([1, 2, 3]) }) };
  }
  const go = (s: Awaited<ReturnType<typeof pictured>>, key: string, input: Record<string, unknown> = {}) =>
    sendService.send(s.w.ctx, s.w.draftId, key,
      { openSendAdapter: s.send.openSendAdapter, openFetchAdapter: s.fetch.openFetchAdapter },
      { forwardOf: s.w.originalId, ...input });

  it.each([
    ["a formatted note", RICH, "<p>See the photo.</p><br><br><hr>"],
    ["a plain note", { note: "See the photo." }, "See the photo.<br><br><hr>"],
    ["no note", { note: "" }, "<div>---------- Forwarded message"],
  ] as const)("the quote keeps the picture where it stood, naming the inline part that travels with it (%s)", async (_shape, n, opens) => {
    const s = await pictured(n);
    expect((await go(s, "fwd-pic-1")).status).toBe("sent");
    const msg = s.send.delivered[0]!;
    expect(msg.html!.startsWith(opens)).toBe(true);
    const quote = msg.html!.slice(msg.html!.indexOf("<blockquote>"));
    expect(quote).toMatch(/<p>Before<\/p><img src="cid:photo@x" alt="Photo" width="320" \/><p>After<\/p>/);
    expect(msg.attachments?.map((a) => a.cid)).toEqual(["photo@x"]);
    // A picture that does not travel, and a remote one, never enter the quote.
    expect(msg.html).not.toContain("gone@x");
    expect(msg.html).not.toContain("tracker.example");
    expect(msg.text).not.toContain("cid:");
  });

  it.each([
    ["CID:Photo@x", "Photo@x"],
    ["cid:A&amp;B@x", "A&B@x"],
  ])("keeps the matching MIME part for %s", async (src, cid) => {
    const s = await pictured();
    await s.w.db.update(attachments).set({ contentId: "<" + cid + ">" }).where(eq(attachments.id, PIC));
    await s.w.db.update(messageBodies).set({ html: '<p>Chart</p><img src="' + src + '">' })
      .where(eq(messageBodies.messageId, s.w.originalId));
    expect((await go(s, "pic-spelling")).status).toBe("sent");
    const msg = s.send.delivered[0]!;
    expect(msg.html).toContain('src="' + src + '"');
    const raw = await new Promise<Buffer>((resolve, reject) => {
      new MailComposer({ ...outboundToMail(msg, "<chart@atelier.example>", FIXED_NOW), disableFileAccess: true, disableUrlAccess: true })
        .compile().build((err: Error | null, out: Buffer) => (err ? reject(err) : resolve(out)));
    });
    const parsed = await normalizeMime(raw);
    expect(parsed.attachments.map((a) => a.contentId)).toEqual([cid]);
    expect(msg.attachments?.map((a) => a.cid)).toEqual([cid]);
  });

  it("a picture sized by its style alone keeps that size, and one the edited quote no longer draws goes as a file", async () => {
    const s = await pictured();
    await s.w.db.update(messageBodies).set({ html: '<p>Lena</p><img src="cid:photo@x" style="border:0; width: 120px; height:40px">' })
      .where(eq(messageBodies.messageId, s.w.originalId));
    expect((await go(s, "fwd-pic-sized")).status).toBe("sent");
    expect(s.send.delivered[0]!.html).toContain('<img src="cid:photo@x" width="120" height="40" />');

    const edited = await pictured({ note: "Only this.", noteHtml: '<p>Only this.</p><blockquote data-quoted-history="edited"><p>Before</p></blockquote>' });
    expect((await go(edited, "fwd-pic-edited")).status).toBe("sent");
    expect(edited.send.delivered[0]!.attachments).toMatchObject([{ filename: "part-2.bin" }]);
    expect(edited.send.delivered[0]!.attachments![0]).not.toHaveProperty("cid");
  });

  it("a picture the person took off the forward leaves the quote too", async () => {
    const s = await pictured();
    expect((await go(s, "fwd-pic-2", { forwardParts: [] })).status).toBe("sent");
    expect(s.send.delivered[0]!.html).not.toContain("<img");
  });

  it("under a plain note, a picture taken off the forward leaves the quote, which keeps its html", async () => {
    const s = await pictured({ note: "See the photo." });
    expect((await go(s, "fwd-pic-3", { forwardParts: [] })).status).toBe("sent");
    const msg = s.send.delivered[0]!;
    expect(msg.html).toContain("<blockquote><p>Before</p>");
    expect(msg.html).not.toContain("<img");
    expect(msg.html).not.toContain("cid:");
    expect(msg.attachments ?? []).toEqual([]);
  });

  it("a plain note joins the html part escaped, with no markup of its own", async () => {
    const s = await pictured({ note: "Use <b>bold</b> & co.\nThanks" });
    expect((await go(s, "fwd-pic-4")).status).toBe("sent");
    const msg = s.send.delivered[0]!;
    expect(msg.html!.startsWith("Use &lt;b&gt;bold&lt;/b&gt; &amp; co.<br>Thanks<br><br><hr><div>")).toBe(true);
    expect(msg.text.startsWith("Use <b>bold</b> & co.\nThanks\n\n---------- Forwarded message")).toBe(true);
  });

  it("a forward of a note-less forward keeps the picture in the nested quote, with its cid", async () => {
    // The first forward as the wire carries it, received back and parsed as ingest parses it.
    const first = await pictured({ note: "" });
    expect((await go(first, "fwd-pic-5")).status).toBe("sent");
    const raw: Buffer = await new Promise((resolve, reject) => {
      new MailComposer({ ...outboundToMail(first.send.delivered[0]!, "<fwd-1@atelier.example>", FIXED_NOW), disableFileAccess: true, disableUrlAccess: true })
        .compile().build((err: Error | null, out: Buffer) => (err ? reject(err) : resolve(out)));
    });
    const parsed = await normalizeMime(raw);
    const pic = parsed.attachments.find((a) => a.filename === "part-2.bin")!;
    expect(pic).toMatchObject({ contentId: "photo@x", inline: true });

    const w = await world({ note: "See the photo.", noteHtml: "<p><strong>See the photo.</strong></p>" });
    await w.db.update(messageBodies).set({ text: parsed.textBody, html: prepareHtmlForStorage(parsed.htmlBody) })
      .where(eq(messageBodies.messageId, w.originalId));
    await w.db.insert(attachments).values({
      accountId: w.ctx.accountId, messageId: w.originalId, filename: pic.filename, contentType: pic.contentType,
      sizeBytes: 3, partId: pic.partId, inline: pic.inline, contentId: pic.contentId,
    });
    const send = sendSpy();
    const fetch = fetchSpy({ [pic.partId!]: new Uint8Array([1, 2, 3]) });
    expect((await sendService.send(w.ctx, w.draftId, "fwd-pic-6",
      { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter },
      { forwardOf: w.originalId })).status).toBe("sent");
    const msg = send.delivered[0]!;
    const quote = msg.html!.slice(msg.html!.indexOf("<blockquote>"));
    expect(quote).toMatch(/<p>Before<\/p><img src="cid:photo@x" alt="Photo" width="320" \/><p>After<\/p>/);
    expect(msg.attachments?.map((a) => a.cid)).toEqual(["photo@x"]);
  });
});

/** The common html shapes of a forwarded letter, under no note, a plain note and a bold one. */
describe("a forwarded html letter reads as it was written in the quote", () => {
  const NOTES = [
    ["no note", { note: "" }],
    ["a plain note", { note: "See below." }],
    ["a bold note", { note: "See below.", noteHtml: "<p><strong>See below.</strong></p>" }],
  ] as const;
  type Note = (typeof NOTES)[number][1];
  async function forward(n: Note, origHtml: string, set: { text?: string; pic?: string } = {}) {
    const w = await world({ ...n, origHtml });
    if (set.text !== undefined) await w.db.update(messageBodies).set({ text: set.text }).where(eq(messageBodies.messageId, w.originalId));
    if (set.pic) {
      await w.db.insert(attachments).values({
        accountId: w.ctx.accountId, messageId: w.originalId, filename: "crane.jpg",
        contentType: "image/jpeg", sizeBytes: 3, partId: "2", inline: true, contentId: `<${set.pic}>`,
      });
    }
    const send = sendSpy();
    const fetch = fetchSpy({ "2": new Uint8Array([1, 2, 3]) });
    expect((await sendService.send(w.ctx, w.draftId, `fwd-read-${crypto.randomUUID()}`,
      { openSendAdapter: send.openSendAdapter, openFetchAdapter: fetch.openFetchAdapter },
      { forwardOf: w.originalId })).status).toBe("sent");
    const msg = send.delivered[0]!;
    const quote = msg.html === undefined ? null : msg.html.slice(msg.html.indexOf("<blockquote>"));
    return { msg, quote, read: quote === null ? "" : htmlToPlainText(quote) };
  }
  const GMAIL = '<div dir="ltr"><div>Hi Sam,</div><div><br></div><div>Here are the numbers for Q3.</div>'
    + "<div>Revenue is up 4%.</div><div>Costs are flat.</div><div><br></div><div>Best,</div><div>Lena</div></div>";

  it.each(NOTES)("a letter written one div per line keeps its lines (%s)", async (_shape, n) => {
    const { read } = await forward(n, GMAIL);
    expect(read).toContain("> Hi Sam,\n> \n> Here are the numbers for Q3.\n> Revenue is up 4%.\n> Costs are flat.\n> \n> Best,\n> Lena");
  });

  it.each(NOTES)("a picture between div lines stays in place and the lines stay apart (%s)", async (_shape, n) => {
    const { msg, quote, read } = await forward(n,
      '<div>Here is the crane we saw.</div><div><img src="cid:ii_m1" alt="crane.jpg" width="320" height="240"><br></div>'
      + "<div>Taken on Sunday.</div><div>Lena</div>", { pic: "ii_m1" });
    expect(quote).toMatch(/Here is the crane we saw\.<br \/><img src="cid:ii_m1" alt="crane.jpg" width="320" height="240" \/><br \/>Taken on Sunday\./);
    expect(read).toContain("> Taken on Sunday.\n> Lena");
    expect(msg.attachments?.map((a) => a.cid)).toEqual(["ii_m1"]);
  });

  it.each(NOTES)("a table receipt keeps its cells apart (%s)", async (_shape, n) => {
    const { read } = await forward(n, "<table><tr><th>Item</th><th>Qty</th><th>Price</th></tr>"
      + "<tr><td>Desk lamp</td><td>2</td><td>15.00</td></tr><tr><td>Total</td><td></td><td>30.00</td></tr></table>");
    expect(read).toMatch(/> Item\W+Qty\W+Price\n> Desk lamp\W+2\W+15\.00\n> Total\W+30\.00/);
    expect(read).not.toContain("215.00");
  });

  it.each(NOTES)("the document head never reaches the quote (%s)", async (_shape, n) => {
    const { read } = await forward(n, "<html><head><title>Mailer title</title></head><body><noscript>Enable js</noscript><h1>Hello</h1><p>Body</p></body></html>");
    expect(read).toContain("> Hello\n> Body");
    expect(read).not.toContain("Mailer title");
    expect(read).not.toContain("Enable js");
  });

  it.each(NOTES)("an original past the stored cap is quoted whole, never cut at the cap (%s)", async (_shape, n) => {
    const lines = Array.from({ length: 6000 }, (_, i) => `Line ${i + 1} of 6000, written out in full.`);
    const stored = prepareHtmlForStorage(lines.map((l) => `<div>${l}</div>`).join(""))!;
    expect(stored.length).toBeLessThan(lines.join("").length + 6000 * 11);
    const { msg, quote } = await forward(n, stored, { text: lines.join("\n") });
    expect(msg.text).toContain("Line 6000 of 6000, written out in full.");
    if (n.note === "" || !("noteHtml" in n)) expect(msg.html).toBeUndefined();
    else expect(quote).toContain("Line 5999 of 6000, written out in full.<br>Line 6000 of 6000, written out in full.");
  });

  it.each(NOTES)("a letter whose html shows only a remote picture forwards its words, never an empty quote (%s)", async (_shape, n) => {
    const { msg, quote } = await forward(n,
      '<p><a href="https://shop.example/sale"><img src="https://cdn.example/flyer.jpg" alt="Autumn sale"></a></p><p><img src="https://cdn.example/b.jpg"></p>',
      { text: "Autumn sale, 30% off everything. Shop: https://shop.example/sale" });
    expect(msg.text).toContain("Autumn sale, 30% off everything.");
    if ("noteHtml" in n) expect(quote).toContain("Autumn sale, 30% off everything.");
    else expect(msg.html).toBeUndefined();
  });
});

describe("forwardParts — only the files the person kept leave", () => {
  const A = "aaaaaaaa-0000-4000-8000-000000000001";
  const B = "bbbbbbbb-0000-4000-8000-000000000002";
  const C = "cccccccc-0000-4000-8000-000000000003";
  async function threeParts(opts: { noForward?: boolean } = {}) {
    const w = await world(opts);
    for (const [id, partId] of [[A, "2"], [B, "3"], [C, "4"]] as const) {
      await w.db.insert(attachments).values({
        id, accountId: w.ctx.accountId, messageId: w.originalId, filename: `f-${partId}.bin`,
        contentType: "application/octet-stream", sizeBytes: 1, partId, inline: false,
      });
    }
    return { w, send: sendSpy(), fetch: fetchSpy({ "2": new Uint8Array([2]), "3": new Uint8Array([3]), "4": new Uint8Array([4]) }) };
  }
  const go = (s: Awaited<ReturnType<typeof threeParts>>, key: string, input: Record<string, unknown>) =>
    sendService.send(s.w.ctx, s.w.draftId, key,
      { openSendAdapter: s.send.openSendAdapter, openFetchAdapter: s.fetch.openFetchAdapter },
      { forwardOf: s.w.originalId, ...input });

  it("sends only the named subset, in id order", async () => {
    const s = await threeParts();
    expect((await go(s, "fp-1", { forwardParts: [C, A] })).status).toBe("sent");
    expect(s.fetch.asked).toEqual(["2", "4"]);
    expect(s.send.delivered[0]!.attachments?.map((a) => a.filename)).toEqual(["part-2.bin", "part-4.bin"]);
  });

  it("an empty list sends the quote with none of the files", async () => {
    const s = await threeParts();
    expect((await go(s, "fp-2", { forwardParts: [] })).status).toBe("sent");
    expect(s.fetch.asked).toEqual([]);
    expect(s.send.delivered[0]!.attachments ?? []).toEqual([]);
    expect(s.send.delivered[0]!.text).toContain("Here is the plan.");
  });

  it("the field absent sends every part, as before", async () => {
    const s = await threeParts();
    expect((await go(s, "fp-3", {})).status).toBe("sent");
    expect(s.fetch.asked).toEqual(["2", "3", "4"]);
  });

  it("a part of another message or another account refuses 409 before anything is reserved or fetched", async () => {
    const s = await threeParts();
    const other = await seedMessage(s.w.db, { accountId: s.w.ctx.accountId, subject: "other" });
    const [mine] = await s.w.db.insert(attachments).values({
      accountId: s.w.ctx.accountId, messageId: other.id, filename: "other.bin",
      contentType: "application/octet-stream", sizeBytes: 1, partId: "2", inline: false,
    }).returning();
    const stranger = await seedSession(s.w.db, { now: FIXED_NOW });
    const theirs = await seedMessage(s.w.db, { accountId: stranger.accountId, subject: "theirs" });
    const [foreign] = await s.w.db.insert(attachments).values({
      accountId: stranger.accountId, messageId: theirs.id, filename: "theirs.bin",
      contentType: "application/octet-stream", sizeBytes: 1, partId: "2", inline: false,
    }).returning();
    for (const [key, id] of [["fp-4a", mine!.id], ["fp-4b", foreign!.id]] as const) {
      const err = await go(s, key, { forwardParts: [A, id] }).catch((e: unknown) => e as { httpStatus?: number; code?: string });
      expect((err as { httpStatus?: number }).httpStatus).toBe(409);
      expect((err as { code?: string }).code).toBe("forward_parts_changed");
    }
    expect(s.fetch.asked).toEqual([]);
    expect(s.send.delivered).toHaveLength(0);
    expect(await s.w.db.select().from(outboundSends)).toHaveLength(0);
    const [row] = await s.w.db.select().from(drafts).where(eq(drafts.id, s.w.draftId));
    expect(row!.status).toBe("draft");
  });

  it("a no_forward original still refuses 403 first, whatever parts are named", async () => {
    const s = await threeParts({ noForward: true });
    const err = await go(s, "fp-5", { forwardParts: ["dddddddd-0000-4000-8000-000000000009"] })
      .catch((e: unknown) => e as { httpStatus?: number });
    expect((err as { httpStatus?: number }).httpStatus).toBe(403);
  });

  it("two forwards of one letter with different selections are two messages, not a duplicate", async () => {
    const s = await threeParts();
    expect((await go(s, "fp-6a", { forwardParts: [A] })).status).toBe("sent");
    const [d2] = await s.w.db.insert(drafts).values({
      accountId: s.w.ctx.accountId, mailboxId: (await s.w.db.select().from(drafts))[0]!.mailboxId,
      subject: "Fwd: Q3 plan", body: "Passing this along.", to: [{ name: null, address: "sam@example.test" }],
      cc: [], bcc: [], status: "draft", createdAt: FIXED_NOW, updatedAt: FIXED_NOW,
    }).returning();
    const res = await sendService.send(s.w.ctx, d2!.id, "fp-6b",
      { openSendAdapter: s.send.openSendAdapter, openFetchAdapter: s.fetch.openFetchAdapter },
      { forwardOf: s.w.originalId, forwardParts: [B] });
    expect(res.status).toBe("sent");
    expect(res.firstSend).toBeUndefined();
    expect(s.send.delivered).toHaveLength(2);
  });

  it("Send again of a held forward that kept some files never sends the removed ones: unmatched, nothing goes", async () => {
    const s = await threeParts();
    // The row names its original, as a phone forward's row does.
    await s.w.db.update(drafts).set({ forwardOfMessageId: s.w.originalId }).where(eq(drafts.id, s.w.draftId));
    let lost = true;
    const taken: OutboundMessage[] = [];
    const deps = {
      openFetchAdapter: s.fetch.openFetchAdapter,
      openSendAdapter: async (): Promise<SendAdapter> => ({
        async send(msg: OutboundMessage, opts?: SendOptions) {
          await opts?.beforeRelease?.();
          taken.push(msg);
          // Taken, and the answer lost: the send is held.
          if (lost) throw Object.assign(new Error("Timeout"), { code: "ETIMEDOUT" });
          return { providerMessageId: msg.messageId ?? "<none>" };
        },
        async messageInSent() { return false; },
        async close() { /* nothing */ },
      }),
    };
    expect((await sendService.send(s.w.ctx, s.w.draftId, "fp-7", deps, { forwardOf: s.w.originalId, forwardParts: [A, C] })).status)
      .toBe("unverified");
    lost = false;
    const again = await sendService.send(s.w.ctx, s.w.draftId, "fp-7-again", deps, { again: true }).catch((e: unknown) => e);
    expect(again).toMatchObject({ code: "send_again_changed", httpStatus: 409 });
    expect(taken.map((m) => m.attachments?.map((a) => a.filename)), "a removed file went").toEqual([["part-2.bin", "part-4.bin"]]);
    expect(s.fetch.asked).toEqual(["2", "4"]);
  });
});

/**
 * THE KEPT LIST ON THE DRAFT ROW (`drafts.forward_parts`): a forward trimmed on one device and sent
 * from another sends only the kept files. The request's list wins over the row's; one resolved list
 * feeds both the part selection and the content claim.
 */
describe("forwardParts — the draft row's kept list", () => {
  const A = "aaaaaaaa-0000-4000-8000-000000000001";
  const B = "bbbbbbbb-0000-4000-8000-000000000002";
  const C = "cccccccc-0000-4000-8000-000000000003";
  async function kept(rowParts: string[] | null) {
    const w = await world();
    for (const [id, partId] of [[A, "2"], [B, "3"], [C, "4"]] as const) {
      await w.db.insert(attachments).values({
        id, accountId: w.ctx.accountId, messageId: w.originalId, filename: `f-${partId}.bin`,
        contentType: "application/octet-stream", sizeBytes: 1, partId, inline: false,
      });
    }
    await w.db.update(drafts).set({ forwardOfMessageId: w.originalId, forwardParts: rowParts }).where(eq(drafts.id, w.draftId));
    return { w, send: sendSpy(), fetch: fetchSpy({ "2": new Uint8Array([2]), "3": new Uint8Array([3]), "4": new Uint8Array([4]) }) };
  }
  const go = (s: Awaited<ReturnType<typeof kept>>, draftId: string, key: string, input: Record<string, unknown>) =>
    sendService.send(s.w.ctx, draftId, key,
      { openSendAdapter: s.send.openSendAdapter, openFetchAdapter: s.fetch.openFetchAdapter }, input);

  it("a row holding two of three, sent with no list, sends those two and the Sent copy lists two", async () => {
    const s = await kept([A, C]);
    expect((await go(s, s.w.draftId, "fk-1", {})).status).toBe("sent");
    expect(s.fetch.asked).toEqual(["2", "4"]);
    expect(s.send.delivered[0]!.attachments?.map((a) => a.filename)).toEqual(["part-2.bin", "part-4.bin"]);
  });

  it("the request's list wins over the row's", async () => {
    const s = await kept([A, C]);
    expect((await go(s, s.w.draftId, "fk-2", { forwardOf: s.w.originalId, forwardParts: [A] })).status).toBe("sent");
    expect(s.fetch.asked).toEqual(["2"]);
  });

  it("nothing stored and nothing named sends every part", async () => {
    const s = await kept(null);
    expect((await go(s, s.w.draftId, "fk-3", {})).status).toBe("sent");
    expect(s.fetch.asked).toEqual(["2", "3", "4"]);
  });

  it("the same message via the row or via the request is one claim: the second press delivers nothing", async () => {
    const s = await kept([A, C]);
    expect((await go(s, s.w.draftId, "fk-4a", {})).status).toBe("sent");
    const [d2] = await s.w.db.insert(drafts).values({
      accountId: s.w.ctx.accountId, mailboxId: (await s.w.db.select().from(drafts))[0]!.mailboxId,
      subject: "Fwd: Q3 plan", body: "Passing this along.", to: [{ name: null, address: "sam@example.test" }],
      cc: [], bcc: [], status: "draft", createdAt: FIXED_NOW, updatedAt: FIXED_NOW,
    }).returning();
    await go(s, d2!.id, "fk-4b", { forwardOf: s.w.originalId, forwardParts: [C, A] }).catch(() => null);
    expect(s.send.delivered, "one forward, two claim digests").toHaveLength(1);
  });
});

it("delivers a reply with the original attributed in both parts", async () => {
  const w = await world({ note: "Noon works for me." });
  const [original] = await w.db.select().from(messages).where(eq(messages.id, w.originalId));
  await w.db.update(drafts).set({
    inReplyToMessageId: w.originalId,
    subject: "Re: Workshop plan",
    to: [{ name: original!.fromName, address: original!.fromAddress }],
  }).where(eq(drafts.id, w.draftId));
  const send = sendSpy();
  await expect(sendService.send(w.ctx, w.draftId, "reply-with-history", send))
    .resolves.toMatchObject({ status: "sent" });
  expect(send.delivered).toHaveLength(1);
  const bytes = await new MailComposer({
    ...outboundToMail(send.delivered[0]!, "<reply@example.invalid>", FIXED_NOW),
    disableFileAccess: true,
    disableUrlAccess: true,
  }).compile().build();
  const message = await normalizeMime(bytes);
  expect(message.htmlBody).toMatch(/Noon works for me\.[\s\S]*On .+ wrote:<\/p><blockquote>Here is the plan\.<br>Regards, Lena<\/blockquote>/);
  expect(message.textBody).toMatch(/Noon works for me\.\n\nOn .+ wrote:\n> Here is the plan\.\n> Regards, Lena$/);
});

it.each([
  [undefined, "06:00 UTC"],
  ["Europe/Zurich", "08:00 GMT+2"],
] as const)("dates a reply's quote on the clock %s", async (forwardZone, time) => {
  const w = await world({ note: "Noon works for me." });
  const [original] = await w.db.select().from(messages).where(eq(messages.id, w.originalId));
  await w.db.update(messages).set({ date: new Date("2026-09-26T06:00:00.000Z") }).where(eq(messages.id, w.originalId));
  await w.db.update(drafts).set({
    inReplyToMessageId: w.originalId, to: [{ name: original!.fromName, address: original!.fromAddress }],
  }).where(eq(drafts.id, w.draftId));
  const send = sendSpy();
  await sendService.send(w.ctx, w.draftId, "reply-on-a-clock", send, { ...(forwardZone ? { forwardZone } : {}) });
  for (const part of [send.delivered[0]!.text, send.delivered[0]!.html]) {
    expect(part).toMatch(new RegExp(`On Sat, Sep 26, 2026, ${time.replace("+", "\\+")}, .+ wrote:`));
  }
});

it.each(["reply all", "reply to a sent letter", "German reply"] as const)(
  "delivers attributed history for %s",
  async (kind) => {
    const w = await world({ note: "Noon works for me." });
    const [original] = await w.db.select().from(messages).where(eq(messages.id, w.originalId));
    const correspondent = { name: "Chris", address: "chris@example.invalid" };
    const sender = { name: original!.fromName, address: original!.fromAddress };
    if (kind === "reply all") {
      await w.db.update(messages).set({ ccAddresses: [correspondent] }).where(eq(messages.id, w.originalId));
    }
    if (kind === "reply to a sent letter") {
      const [draft] = await w.db.select().from(drafts).where(eq(drafts.id, w.draftId));
      const [mailbox] = await w.db.select().from(mailboxes).where(eq(mailboxes.id, draft!.mailboxId));
      await w.db.update(messages).set({
        fromAddress: mailbox!.address,
        toAddresses: [correspondent],
      }).where(eq(messages.id, w.originalId));
    }
    if (kind === "German reply") {
      await w.db.insert(accountSettings).values({ accountId: w.ctx.accountId, locale: "de" })
        .onConflictDoUpdate({ target: accountSettings.accountId, set: { locale: "de" } });
    }
    await w.db.update(drafts).set({
      inReplyToMessageId: w.originalId,
      subject: "Re: Workshop plan",
      to: [kind === "reply to a sent letter" ? correspondent : sender],
      cc: kind === "reply all" ? [correspondent] : [],
    }).where(eq(drafts.id, w.draftId));
    const send = sendSpy();
    await expect(sendService.send(w.ctx, w.draftId, "reply-with-history", send))
      .resolves.toMatchObject({ status: "sent" });
    expect(send.delivered[0]?.text).toContain("\n> Here is the plan.\n> Regards, Lena");
    expect(send.delivered[0]?.html).toContain("<blockquote>Here is the plan.<br>Regards, Lena</blockquote>");
    if (kind === "German reply") {
      expect(send.delivered[0]?.text).toMatch(/\nAm .+ schrieb .+:\n>/);
      expect(send.delivered[0]?.html).toMatch(/<p>Am .+ schrieb .+:<\/p><blockquote>/);
    }
    if (kind === "reply all") {
      const [readdressed] = await w.db.insert(drafts).values({
        accountId: w.ctx.accountId,
        mailboxId: original!.mailboxId,
        inReplyToMessageId: w.originalId,
        to: [sender],
        cc: [correspondent, { name: null, address: "guest@example.invalid" }],
        subject: "Re: Workshop plan",
        body: "Noon works for me.",
        status: "draft",
      }).returning();
      await expect(sendService.send(w.ctx, readdressed!.id, "reply-to-a-new-recipient", send))
        .resolves.toMatchObject({ status: "sent" });
      expect(send.delivered[1]?.text).toBe("Noon works for me.");
      expect(send.delivered[1]?.html).toBeUndefined();
    }
  },
);
