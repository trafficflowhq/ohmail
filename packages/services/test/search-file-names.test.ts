import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { attachments, messageBodies } from "@trafficflow/db";
import { SearchService } from "../src/index.js";
import { makeCtx, seedMessage, seedSearchDocuments } from "./helpers.js";

/**
 * A QUERY SHAPED LIKE A FILE NAME reads the attachments' names first (the Postgres stores: the server's, the desktop's
 * PGlite). Here the letter's search document was built before its attachment row was written, so the document does
 * not hold the name: only the attachments do. On 21 Dec a typed invoice file name answered after 22 s with a closest-words
 * list of unrelated letters. Watched red: no letter found, the typo tier answered.
 */
const pgStore = process.env.OHMAIL_TEST_DIALECT !== "sqlite";
const NAME = "INV-209900123.pdf";

async function corpus() {
  const world = await makeCtx();
  const { db, accountId, mailboxId } = world;
  const invoice = await seedMessage(db, accountId, mailboxId, {
    subject: "December invoice", from: "billing@brightmoor.example", folder: "INBOX", date: new Date("2026-12-01T09:00:00Z"),
  });
  await db.insert(messageBodies).values({ messageId: invoice, accountId, text: "Hello, the invoice is attached." });
  const other = await seedMessage(db, accountId, mailboxId, {
    subject: "Lunch on Friday", from: "mira.stone@friends.example", folder: "INBOX", date: new Date("2026-12-02T09:00:00Z"),
  });
  await db.insert(messageBodies).values({ messageId: other, accountId, text: "re: shall we meet at noon" });
  const archived = await seedMessage(db, accountId, mailboxId, {
    subject: "Older statement", from: "billing@brightmoor.example", folder: "Archive", date: new Date("2025-03-01T09:00:00Z"),
  });
  await db.insert(messageBodies).values({ messageId: archived, accountId, text: "Statement attached." });
  await seedSearchDocuments(db, accountId);
  // Written after the documents: only the attachments name the files.
  const file = (messageId: string, filename: string) =>
    ({ id: randomUUID(), accountId, messageId, filename, contentType: "application/pdf", sizeBytes: 1000 });
  await db.insert(attachments).values([file(invoice, NAME), file(archived, "inv-209800111.pdf"), file(archived, "Statement_2025.pdf")]);
  return { ...world, invoice, other, archived };
}

describe.skipIf(!pgStore)("a file name is read from the attachments first", () => {
  it("finds the letter whose attachment carries the name, in the exact tier, case-folded", async () => {
    const { ctx, invoice } = await corpus();
    const svc = new SearchService();
    for (const q of [NAME, "inv-209900123.pdf", "Inv-209900123.PDF"]) {
      const r = await svc.search(ctx, { q, parts: "page" });
      expect(r.items.map((m) => m.id), q).toEqual([invoice]);
      expect(r.tier, q).toBe("exact");
    }
  });

  it("the counts, the grouped page and the date orders read the same letters", async () => {
    const { ctx, invoice } = await corpus();
    const svc = new SearchService();
    for (const parts of ["estimate", "summary"] as const) {
      const r = await svc.search(ctx, { q: NAME, parts });
      expect(r.total, parts).toBe(1);
      expect(r.tier, parts).toBe("exact");
    }
    const grouped = await svc.search(ctx, { q: NAME, parts: "page", group: "conversation" });
    expect(grouped.items.map((m) => m.id)).toEqual([invoice]);
    for (const sort of ["date_desc", "date_asc", "sender"] as const) {
      const r = await svc.search(ctx, { q: NAME, parts: "page", sort });
      expect(r.items.map((m) => m.id), sort).toEqual([invoice]);
    }
  });

  it("a name's start finds it; the search's filters still hold", async () => {
    const { ctx, archived } = await corpus();
    const svc = new SearchService();
    for (const q of ["Statement_2025.pdf", "statement_2025.pd"]) {
      const r = await svc.search(ctx, { q, parts: "page" });
      expect(r.items.map((m) => m.id), q).toEqual([archived]);
    }
    const inbox = await svc.search(ctx, { q: "Statement_2025.pdf", parts: "page", filters: { folder: "INBOX" } });
    expect(inbox.items).toEqual([]);
  });

  it("CONTROL: a name no attachment carries finds nothing exactly", async () => {
    const { ctx } = await corpus();
    const r = await new SearchService().search(ctx, { q: "inv-209900001.pdf", parts: "page" });
    expect(r.items.filter((m) => r.tier === "exact" && m.subject === "December invoice")).toEqual([]);
  });
});

describe("what looks like a file name", () => {
  it("one token ending in an extension that starts with a letter", () => {
    for (const q of ["inv-209900123.pdf", "Invoice_2025-02-14.PDF", "IMG_20240137_0036.jpg", "a.b.c.docx", " scan.tiff "]) {
      expect(SearchService.fileNameShaped(q), q).toBe(true);
    }
    for (const q of ["v1.2", "2026.12", "hello@brightmoor.ch", "-scan.pdf", "two words.pdf", "\"scan.pdf\"", "inv-209900123", ".pdf", "scan.toolongext1"]) {
      expect(SearchService.fileNameShaped(q), q).toBe(false);
    }
  });
});
