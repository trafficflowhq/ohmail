import { describe, expect, it } from "vitest";
import { attachments, messageBodies, messages } from "@trafficflow/db";
import { AttachmentsService } from "../src/attachments-service.js";
import type { ServiceContext } from "../src/context.js";

type AttachmentRow = {
  id: string;
  messageId: string;
  filename: string | null;
  contentType: string;
  sizeBytes: number;
  inline: boolean;
  contentId: string | null;
  partId: string | null;
};

const pdf: AttachmentRow = {
  id: "att-pdf", messageId: "m", filename: "invoice.pdf", contentType: "application/pdf",
  sizeBytes: 30000, inline: false, contentId: null, partId: "3",
};

function logo(inline: boolean, contentId: string | null): AttachmentRow {
  return { id: "att-logo", messageId: "m", filename: "logo.png", contentType: "image/png", sizeBytes: 4000, inline, contentId, partId: "2" };
}

/** Counts every select per table; the rows answer comes from where/limit like the real db. */
function countingCtx(rows: AttachmentRow[], body: { html: string } | null): { ctx: ServiceContext; queries: string[] } {
  const queries: string[] = [];
  const db = {
    select: () => ({
      from: (table: unknown) => {
        if (table === messages) {
          queries.push("messages");
          return { where: () => ({ limit: async () => [{ id: "m" }] }) };
        }
        if (table === messageBodies) {
          queries.push("messageBodies");
          return { where: () => ({ limit: async () => (body ? [body] : []) }) };
        }
        if (table === attachments) {
          queries.push("attachments");
          return { where: () => Promise.resolve(rows) };
        }
        throw new Error("unexpected table");
      },
    }),
  };
  return { ctx: { db, accountId: "acct" } as unknown as ServiceContext, queries };
}

function dto(row: AttachmentRow, inline = row.inline) {
  return { id: row.id, messageId: row.messageId, filename: row.filename, contentType: row.contentType, sizeBytes: row.sizeBytes, inline, contentId: row.contentId };
}

const cases: { name: string; rows: AttachmentRow[]; body: { html: string } | null; queries: string[]; items: ReturnType<typeof dto>[] }[] = [
  { name: "no files at all", rows: [], body: null, queries: ["messages", "attachments"], items: [] },
  { name: "a pdf alone", rows: [pdf], body: null, queries: ["messages", "attachments"], items: [dto(pdf)] },
  { name: "a pdf and a logo already marked inline", rows: [pdf, logo(true, "logo")], body: null, queries: ["messages", "attachments"], items: [dto(logo(true, "logo")), dto(pdf)] },
  { name: "a logo not yet marked inline that the body names", rows: [pdf, logo(false, "logo")], body: { html: '<img src="cid:logo">' }, queries: ["messages", "attachments", "messageBodies"], items: [dto(logo(true, "logo")), dto(pdf)] },
  { name: "a logo not marked inline that the body never names", rows: [pdf, logo(false, "other")], body: { html: '<img src="cid:logo">' }, queries: ["messages", "attachments", "messageBodies"], items: [dto(logo(false, "other")), dto(pdf)] },
];

describe("listing attachments reads the body only when a picture could still need it", () => {
  it("skips the body read for letters whose rows are settled, and reads it once otherwise", async () => {
    for (const c of cases) {
      const { ctx, queries } = countingCtx(c.rows, c.body);
      const items = await new AttachmentsService().listForMessage(ctx, "m");
      expect(queries, c.name).toEqual(c.queries);
      expect(items, c.name).toEqual(c.items);
    }
  });
});