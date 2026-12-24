import { describe, it, expect } from "vitest";
import { attachments as attachmentsTbl } from "@trafficflow/db";
import { createApp, apiRoutes, type ApiDeps } from "@trafficflow/api";
import { makeDeps, seedSession, seedMessage, req, FIXED_NOW, type SeededSession } from "./helpers.js";
import type { Db } from "@trafficflow/services";

const app = createApp(apiRoutes);
const H = (r: Request, d: ApiDeps): Promise<Response> => app.handle(r, { ...d, session: null, idempotency: null });

async function seedAttachment(
  db: Db, accountId: string, messageId: string,
  o: { filename?: string; contentType?: string; sizeBytes?: number; inline?: boolean } = {},
): Promise<string> {
  const [row] = await db.insert(attachmentsTbl).values({
    accountId, messageId,
    filename: o.filename ?? "file.txt",
    contentType: o.contentType ?? "text/plain",
    sizeBytes: o.sizeBytes ?? 10,
    inline: o.inline ?? false,
    partId: "2",
  }).returning();
  return row!.id;
}

describe("attachments routes (JSON metadata surface)", () => {
  it("GET /messages/:id/attachments → { items }", async () => {
    const { db, deps } = await makeDeps();
    const s: SeededSession = await seedSession(db, { now: FIXED_NOW });
    const { id: messageId } = await seedMessage(db, { accountId: s.accountId, folder: "INBOX" });
    await seedAttachment(db, s.accountId, messageId, { filename: "a.pdf", contentType: "application/pdf", sizeBytes: 42 });

    const res = await H(req("GET", `/messages/${messageId}/attachments`, { bearer: s.token }), deps);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({ filename: "a.pdf", contentType: "application/pdf", sizeBytes: 42, messageId });
  });
});
