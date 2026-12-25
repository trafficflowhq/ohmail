import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { inArray } from "drizzle-orm";
import type { KeyProvider } from "@trafficflow/core/mail";
import { draftFilePiecePath, draftFiles, sweepDraftFiles, type DraftFilePieces, type Tx } from "@trafficflow/db";
import { DraftFilesService, draftFileStore } from "@trafficflow/services/draft-files";
import { draftFilesRoutes } from "@trafficflow/api/desktop-host";
import type { Route } from "@trafficflow/api/local";
import { filesOnDisk, localDraftFilePieces } from "./local-draft-file-pieces.js";

/**
 * THE FILES OF A DRAFT, KEPT BY THIS COMPUTER'S OWN ENGINE as an account's server keeps them: the same service and routes,
 * over sealed pieces in a folder of the data directory. They live and end with their draft, as its words do. The desktop entry
 * (`main.ts`) hands it in; it is never imported by the engine, which a phone bundles too and which keeps no files there.
 */
export interface DraftFilesHere {
  readonly routes: Route[];
  /** New files are taken. `false` is the way out: what is here is still named, read, sent, taken off and cleaned up. */
  readonly takes: boolean;
  /** Only with a durable key: a file sealed under a key of one launch could not be opened by the next. */
  service(keys: KeyProvider): DraftFilesService;
  /** The bytes of every ended file, then its row (`sweepDraftFiles`); and the pieces of files whose row is gone over a day. */
  sweep(db: Tx, now: Date, onError: (err: unknown) => void): Promise<number>;
}

/** Beside the store, so that whatever removes the store's folder removes them. */
export const DRAFT_FILES_DIR = "letter-files";

/** A piece's name inside its file's folder: digits in the one shape the writer gives. */
const PIECE_NAME = /^(0|[1-9][0-9]*)$/;
/** A folder older than this with no row behind it has lost its file; its pieces go. */
const STRAY_AFTER_MS = 24 * 60 * 60 * 1000;
/** Rows are read for this many ids at a time. */
const ID_GROUP = 200;

/**
 * The pieces of files no row knows: a folder on this computer whose account and id have no row in `draftFiles`,
 * changed over a day before `now`. The rows are read in groups before anything is removed; a file with a row is
 * never touched, whatever its row says. One file's failure is told to `onError` and the others go on.
 */
async function sweepStrays(
  db: Tx, store: string, pieces: DraftFilePieces, now: Date, onError: (err: unknown) => void,
): Promise<number> {
  const before = now.getTime() - STRAY_AFTER_MS;
  const strays = (await filesOnDisk(store)).filter((file) => file.changedAt < before);
  if (strays.length === 0) return 0;
  const known = new Set<string>();
  for (let from = 0; from < strays.length; from += ID_GROUP) {
    const ids = strays.slice(from, from + ID_GROUP).map((file) => file.id);
    const found = await db
      .select({ accountId: draftFiles.accountId, id: draftFiles.id })
      .from(draftFiles)
      .where(inArray(draftFiles.id, ids));
    for (const row of found) known.add(`${row.accountId}\u0000${row.id}`);
  }
  let removed = 0;
  for (const stray of strays) {
    if (known.has(`${stray.accountId}\u0000${stray.id}`)) continue;
    try {
      const names = await readdir(join(store, "kept", stray.accountId, stray.id));
      const paths = names
        .filter((name) => PIECE_NAME.test(name))
        .map((name) => draftFilePiecePath(stray.accountId, stray.id, Number(name)));
      if (paths.length > 0) await pieces.remove(paths);
      removed += 1;
    } catch (err) {
      // Said by the caller; the next pass tries this folder again.
      onError(err);
    }
  }
  return removed;
}

export function draftFilesHere(dataDir: string, takes = true): DraftFilesHere {
  const store = join(dataDir, DRAFT_FILES_DIR);
  const pieces = localDraftFilePieces(store);
  return {
    routes: draftFilesRoutes,
    takes,
    // One account, its own disk: whoever reaches this door may put files here, unless it is closed.
    service: (keys) => new DraftFilesService(draftFileStore(keys, pieces), () => takes),
    sweep: async (db, now, onError) => {
      const swept = await sweepDraftFiles(db, pieces, now, { onError });
      return swept.cleared + await sweepStrays(db, store, pieces, now, onError);
    },
  };
}
