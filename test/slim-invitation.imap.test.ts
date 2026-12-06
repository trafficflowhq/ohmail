import { expect, it } from "vitest";
import { ImapAdapter } from "@trafficflow/core/adapters/imap";
import { attachmentRowsOf } from "@trafficflow/core/adapters/drizzle-repo";
import { invitationWithoutEvent, normalizeMime } from "@trafficflow/core/mail";
import { attachments } from "@trafficflow/db";
import { AttachmentsService } from "../packages/services/src/attachments-service";
import { makeCtx, seedMessage } from "../packages/services/test/helpers";
import { calendarEventsOf } from "../packages/client-engine/src/calendar-events";
import { toAttachmentItem } from "../packages/client-engine/src/engine/attachment-items";
import { greenmailConfig, seedInbox } from "../packages/core/test/adapters/_imapenv";

// The calendar alternative, alongside plain text and HTML, is Outlook's only copy of the event.
it("opens the event card from a slim Outlook invitation with a large agenda", async () => {
  const source = [
    "Message-ID: <agenda-review>", "Subject: Agenda review", "MIME-Version: 1.0",
    "Content-Class: urn:content-classes:calendarmessage", 'Content-Type: multipart/mixed; boundary="files"',
    "", "--files",
    'Content-Type: multipart/alternative; boundary="meeting-alternatives"', "",
    "--meeting-alternatives", "Content-Type: text/plain", "", "Review the agenda",
    "--meeting-alternatives", "Content-Type: text/html", "", "<p>Review the agenda</p>",
    "--meeting-alternatives", "Content-Type: text/calendar; charset=utf-8; method=request",
    "Content-Transfer-Encoding: base64", "", Buffer.from([
      "BEGIN:VCALENDAR", "VERSION:2.0", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:review",
      "DTSTART:20261205T100000Z", "SUMMARY:Agenda review", "END:VEVENT", "END:VCALENDAR",
    ].join("\r\n")).toString("base64"), "--meeting-alternatives--",
    "--files", "Content-Type: application/pdf", "Content-Disposition: attachment; filename=agenda.pdf",
    "Content-Transfer-Encoding: base64", "", Buffer.alloc(1_100_000, 65).toString("base64"), "--files--", "",
  ].join("\r\n");
  const cfg = greenmailConfig();
  await seedInbox(cfg, "agenda-review", { source });

  const adapter = new ImapAdapter(cfg, { capabilityOverrides: { condstore: false } });
  await adapter.connect();
  try {
    const batch = await adapter.changesSince({ folders: { INBOX: { uidValidity: "0", uidNext: 0, highestModseq: "0", known: [] } } });
    expect(batch.creates).toHaveLength(1);
    const change = batch.creates[0]!;
    expect(change.useFingerprintV2).toBe(true);
    const parts = change.attachments!;
    const full = await normalizeMime(source);
    const slim = await normalizeMime(change.raw!);
    expect(slim.textBody).toBe(full.textBody);
    expect(slim.htmlBody).toBe(full.htmlBody);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toEqual(full.attachments[0]);
    expect(parts[0]).toMatchObject({
      filename: null, partId: "1.3", contentType: "text/calendar; method=REQUEST",
      contentSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    const pdf = full.attachments[1]!;
    expect(parts[1]).toEqual({ ...pdf, sizeBytes: expect.any(Number), contentSha256: null, bytesOnDemand: true });

    const { db, accountId, mailboxId, ctx } = await makeCtx();
    const messageId = await seedMessage(db, accountId, mailboxId, change.locator);
    await db.insert(attachments).values(attachmentRowsOf(messageId, accountId, parts));
    const service = new AttachmentsService();
    const list = await service.listForMessage(ctx, messageId);
    expect(invitationWithoutEvent({ headers: slim.headers, attachments: [] })).toBe(true);
    expect(invitationWithoutEvent({ headers: slim.headers, attachments: list })).toBe(false);
    const items = list.map(toAttachmentItem);
    const calendar = items.find((item) => item.calendarBody)!;
    const file = await service.fetchBytes(ctx, calendar.id, { openAdapter: async () => adapter });
    const texts = new Map([[calendar.id, Buffer.from(file.body).toString("utf8")]]);
    expect(calendarEventsOf({
      attachmentsOf: () => ({ state: "ready", items }), calendarTextsOf: () => texts,
    }, messageId).map(({ event }) => event.summary)).toEqual(["Agenda review"]);
  } finally {
    await adapter.close();
  }
});
