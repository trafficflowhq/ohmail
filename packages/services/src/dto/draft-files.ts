import { and, asc, eq, exists, gt, inArray } from "drizzle-orm";
import { draftFiles, drafts } from "@trafficflow/db";
import type { DraftDTO, DraftFileDTO } from "@ohmail/wire";
import { bridgeTx, type Db } from "../context.js";

export function draftFileRowToDTO(f: typeof draftFiles.$inferSelect): DraftFileDTO {
  return {
    id: f.id, filename: f.filename, contentType: f.contentType, sizeBytes: f.sizeBytes, contentSha256: f.contentSha256,
    pieces: f.pieces, received: f.received, ready: f.readyAt !== null, keptUntil: f.expiresAt.toISOString(),
  };
}

/** The drafts with the files the server holds for them, in the order they were announced. A draft without any is left as it is. */
export async function withDraftFiles<T extends DraftDTO>(db: Db, accountId: string, dtos: readonly T[]): Promise<T[]> {
  const ids = dtos.filter((d) => d.status !== "sent").map((d) => d.id);
  if (ids.length === 0) return [...dtos];
  const tx = bridgeTx(db);
  const rows = await tx.select().from(draftFiles).where(and(
    eq(draftFiles.accountId, accountId), inArray(draftFiles.draftId, ids), gt(draftFiles.expiresAt, new Date()),
    // A draft read just before it was discarded names none: its files wait for an Undo, unnamed.
    exists(tx.select({ id: drafts.id }).from(drafts).where(and(eq(drafts.accountId, accountId), eq(drafts.id, draftFiles.draftId)))),
  )).orderBy(asc(draftFiles.createdAt), asc(draftFiles.id));
  const of = new Map<string, DraftFileDTO[]>();
  for (const row of rows) of.set(row.draftId, [...(of.get(row.draftId) ?? []), draftFileRowToDTO(row)]);
  return dtos.map((d) => (of.has(d.id) ? { ...d, files: of.get(d.id)! } : d));
}
