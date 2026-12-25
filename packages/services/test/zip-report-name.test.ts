import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import JSZip from "jszip";
import { attachments as attachmentsTbl } from "@trafficflow/db";
import { AttachmentsService, type OpenAdapter } from "../src/attachments-service.js";
import { makeCtx, seedMessage } from "./helpers.js";

const svc = new AttachmentsService();

interface SeedAtt {
  filename?: string | null; contentType?: string; sizeBytes?: number; inline?: boolean; partId?: string | null; id?: string;
}
async function seedAttachment(
  db: Awaited<ReturnType<typeof makeCtx>>["db"], accountId: string, messageId: string, o: SeedAtt = {},
): Promise<string> {
  const [row] = await db.insert(attachmentsTbl).values({
    id: o.id,
    accountId, messageId,
    // `undefined` gets a generated name; an explicit null stays null — a nameless part is a
    // real wire state.
    filename: o.filename === undefined ? `file-${randomUUID()}.txt` : o.filename,
    contentType: o.contentType ?? "text/plain",
    sizeBytes: o.sizeBytes ?? 10,
    inline: o.inline ?? false,
    partId: o.partId ?? "2",
  }).returning();
  return row!.id;
}

describe("download-all keeps a real attachment when the report lands", () => {
  it("a part named like the report gets a suffix, and the report keeps its own entry", async () => {
    const { db, accountId, mailboxId, ctx } = await makeCtx();
    const messageId = await seedMessage(db, accountId, mailboxId);
    await seedAttachment(db, accountId, messageId, { filename: "_errors.txt", partId: "2" });
    await seedAttachment(db, accountId, messageId, { filename: "missing.pdf", partId: "3", contentType: "application/pdf" });

    const openAdapter: OpenAdapter = async () => ({
      fetchPart: async (_loc, partId) => {
        if (partId === "3") throw new Error("the server refused this part");
        return { contentType: "text/plain", filename: "_errors.txt", body: new TextEncoder().encode("ORIGINAL") };
      },
      close: async () => {},
    });

    const { zip } = await svc.downloadAll(ctx, { messageId }, { openAdapter });
    const loaded = await JSZip.loadAsync(zip);
    expect(Object.keys(loaded.files).sort()).toEqual(["_errors (2).txt", "_errors.txt"]);
    expect(await loaded.files["_errors (2).txt"]!.async("string")).toBe("ORIGINAL");
    expect(await loaded.files["_errors.txt"]!.async("string")).toContain("missing.pdf");
  });

  it("reserves the report name even when every fetch works", async () => {
    const { db, accountId, mailboxId, ctx } = await makeCtx();
    const messageId = await seedMessage(db, accountId, mailboxId);
    const seeds = [
      { filename: "_errors.txt", partId: "2", body: "first" },
      { filename: "_errors.txt", partId: "3", body: "second" },
      { filename: "note.txt", partId: "4", body: "third" },
      { filename: "note.txt", partId: "5", body: "fourth" },
    ];
    // Ascending ids, so the archive's order is the seed's order.
    for (const [i, s] of seeds.entries())
      await seedAttachment(db, accountId, messageId, { ...s, id: `${2 + i}aaaaaaa-0000-4000-8000-000000000001` });

    const bodies = new Map(seeds.map((s) => [s.partId, s.body]));
    const openAdapter: OpenAdapter = async () => ({
      fetchPart: async (_loc, partId) => ({
        contentType: "text/plain", filename: null, body: new TextEncoder().encode(bodies.get(partId ?? "")!),
      }),
      close: async () => {},
    });

    const { zip } = await svc.downloadAll(ctx, { messageId }, { openAdapter });
    const loaded = await JSZip.loadAsync(zip);
    expect(Object.keys(loaded.files)).toEqual(["_errors (2).txt", "_errors (3).txt", "note.txt", "note (2).txt"]);
    expect(await loaded.files["_errors (2).txt"]!.async("string")).toBe("first");
    expect(await loaded.files["_errors (3).txt"]!.async("string")).toBe("second");
    expect(await loaded.files["note.txt"]!.async("string")).toBe("third");
    expect(await loaded.files["note (2).txt"]!.async("string")).toBe("fourth");
  });
});