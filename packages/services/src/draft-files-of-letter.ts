import { and, asc, eq, gt, isNotNull } from "drizzle-orm";
import { draftFiles, type Tx } from "@trafficflow/db";
import { ServiceError } from "./errors.js";

/**
 * WHAT A LETTER TAKES ALONG OF ITS DRAFT'S FILES ON THE SERVER (mail 0257). The press names the whole set it saw, by id, and
 * the send reads the set the draft has under the draft's lock: one missing or one too many refuses, so a file removed on one
 * device never leaves with a press on another, and one added there is never left out in silence. A press that names no set
 * at all comes from an app that knows nothing of these files, or is an appointment's own send: it goes only when it carries
 * every one of them itself ({@link refuseUncarried}).
 */

/** One living, whole file of a draft, as its row holds it. */
export interface HeldDraftFile {
  accountId: string;
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  contentSha256: string;
  pieces: number;
  dekEnc: string;
  dekKeyVersion: number;
}

/** Where the bytes come from; a host without a file store has none. Throws unless the file is exactly what its row says. */
export interface DraftFileSource {
  read(file: HeldDraftFile): Promise<{ filename: string; contentType: string; content: Buffer }>;
}

export const draftFilesChanged = () => new ServiceError(
  "draft_files_changed", 409, "The files of this message changed on another device. Look at them and send it again.",
);

/**
 * The named files in the order they are named, or `null` when they are not exactly the draft's living files, all of them
 * whole. Read inside the transaction that holds the draft's lock.
 */
export async function namedDraftFiles(
  tx: Tx, accountId: string, draftId: string, ids: readonly string[], now: Date,
): Promise<HeldDraftFile[] | null> {
  const rows = await tx.select().from(draftFiles).where(and(
    eq(draftFiles.accountId, accountId), eq(draftFiles.draftId, draftId), gt(draftFiles.expiresAt, now),
  )).orderBy(asc(draftFiles.createdAt), asc(draftFiles.id));
  const living = new Map(rows.map((row) => [row.id, row]));
  if (living.size !== ids.length) return null;
  const named: HeldDraftFile[] = [];
  for (const id of ids) {
    const row = living.get(id);
    if (!row || row.readyAt === null || row.dekEnc === null || row.dekKeyVersion === null) return null;
    living.delete(id);
    named.push({
      accountId, id, filename: row.filename, contentType: row.contentType, sizeBytes: row.sizeBytes, contentSha256: row.contentSha256,
      pieces: row.pieces, dekEnc: row.dekEnc, dekKeyVersion: row.dekKeyVersion,
    });
  }
  return named;
}

/** A file as the press carries it; `null` for a checksum nobody stated. */
export interface CarriedFile {
  filename: string;
  sizeBytes: number;
  contentSha256: string | null;
}

/**
 * A PRESS THAT NAMES NO SET, while its draft has files here: refused unless each of them rides with it, or the letter would
 * leave without a file and the send would end that file. `carried` is asked only when there is something to compare. A row
 * without a key is a device's copy of the list and holds nothing.
 */
export async function refuseUncarried(
  tx: Tx, accountId: string, draftId: string, now: Date, carried: () => readonly CarriedFile[],
): Promise<ServiceError | null> {
  const living = await tx.select({
    filename: draftFiles.filename, sizeBytes: draftFiles.sizeBytes, contentSha256: draftFiles.contentSha256,
  }).from(draftFiles).where(and(
    eq(draftFiles.accountId, accountId), eq(draftFiles.draftId, draftId), gt(draftFiles.expiresAt, now), isNotNull(draftFiles.dekEnc),
  ));
  if (living.length === 0) return null;
  const left = [...carried()];
  for (const file of living) {
    // A file whose content nobody stated may be another one of the same name and size: it does not count as this one.
    const at = left.findIndex((c) => c.filename === file.filename && c.sizeBytes === file.sizeBytes && c.contentSha256 === file.contentSha256);
    if (at < 0) {
      return new ServiceError(
        "draft_files_unseen", 409,
        "This message has a file that this version of ohmail does not show, so it was not sent. Update ohmail or reload the page, and send it from there.",
      );
    }
    left.splice(at, 1);
  }
  return null;
}
