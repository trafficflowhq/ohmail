import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rmdir, stat, unlink, type FileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { DraftFilePieces } from "@trafficflow/db";

/**
 * THE SEALED PIECES OF A DRAFT'S FILES ON THIS COMPUTER: the desktop engine's own store where the Cloud has an
 * object store. Everything handed here is sealed already — no key and no plain byte ever arrives — and only a
 * path in the shape `draftFilePiecePath` writes may name a file, so nothing outside the folder is touched.
 */

/** The uuid that names both an account's folder and a file's folder. */
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** The one shape a piece's path has: `kept/`, an account uuid, a file uuid, a piece number. Anchored whole. */
const PIECE_PATH = new RegExp(`^kept\\/${UUID}\\/${UUID}\\/(?:0|[1-9][0-9]*)$`);
/** A folder name that is exactly one uuid. */
const UUID_NAME = new RegExp(`^${UUID}$`);

const isNotFound = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === "ENOENT";
/** What an emptying rmdir answers when the folder is already gone or still holds a piece. */
const isFolderSettled = (err: unknown): boolean => ["ENOENT", "ENOTEMPTY"].includes((err as NodeJS.ErrnoException).code ?? "");

/** What a write is called until it is whole. */
const TEMP = "unfinished-";
const TEMP_NAME = /^unfinished-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What a program that ended in the middle of a write left behind; only names this file gives, and only in its own folder. */
async function removeUnfinished(dir: string): Promise<void> {
  const names = await readdir(join(dir, "kept"), { recursive: true }).catch((err: unknown) => {
    if (isNotFound(err)) return [];
    throw err;
  });
  for (const name of names) {
    if (TEMP_NAME.test(basename(name))) await unlink(join(dir, "kept", name)).catch((err: unknown) => { if (!isNotFound(err)) throw err; });
  }
}

/** The files that have a folder here, and when each folder last changed. */
export async function filesOnDisk(dir: string): Promise<Array<{ accountId: string; id: string; changedAt: number }>> {
  const root = join(dir, "kept");
  const out: Array<{ accountId: string; id: string; changedAt: number }> = [];
  // A folder that is not there is empty; one that goes away mid-read is left out.
  const list = async (at: string): Promise<Array<{ name: string }>> => {
    const entries = await readdir(at, { withFileTypes: true }).catch((err: unknown) => {
      if (isNotFound(err)) return [];
      throw err;
    });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => ({ name: entry.name }));
  };
  for (const account of await list(root)) {
    if (!UUID_NAME.test(account.name)) continue;
    for (const file of await list(join(root, account.name))) {
      if (!UUID_NAME.test(file.name)) continue;
      const info = await stat(join(root, account.name, file.name)).catch((err: unknown) => {
        if (isNotFound(err)) return null;
        throw err;
      });
      if (info !== null) out.push({ accountId: account.name, id: file.name, changedAt: info.mtimeMs });
    }
  }
  return out;
}

export function localDraftFilePieces(dir: string): DraftFilePieces {
  /** Once a start, before the first write or removal; one that failed is tried again by the next. */
  let tidying: Promise<void> | null = null;
  const tidied = (): Promise<void> => (tidying ??= removeUnfinished(dir).catch((err: unknown) => {
    tidying = null;
    throw err;
  }));
  /** The one door to a file: the shape test runs BEFORE any file is touched, and `dir` keeps the result inside. */
  const targetOf = (objectPath: string): string => {
    if (!PIECE_PATH.test(objectPath)) throw new Error("not the path of a draft file piece");
    return join(dir, objectPath);
  };
  return {
    async put(objectPath, bytes) {
      const target = targetOf(objectPath);
      await tidied();
      const folder = dirname(target);
      // A temporary name beside the target: the piece appears by rename alone, whole or not at all.
      const temp = join(folder, `${TEMP}${randomUUID()}`);
      let handle: FileHandle | null = null;
      try {
        await mkdir(folder, { recursive: true, mode: 0o700 });
        handle = await open(temp, "wx", 0o600);
        await handle.writeFile(bytes);
        await handle.sync();
        await handle.close();
        handle = null;
        await rename(temp, target);
      } catch (err) {
        if (handle) await handle.close().catch(() => undefined);
        await unlink(temp).catch(() => undefined);
        throw err;
      }
    },
    async download(objectPath, opts) {
      const target = targetOf(objectPath);
      // The size is judged by stat, before a byte is read; a piece that is not there answers 404, which is
      // what the store above reads as "gone for good".
      const size = await stat(target).catch((err: unknown) => {
        throw isNotFound(err) ? Object.assign(new Error("the store has no such piece"), { status: 404 }) : err;
      });
      if (opts?.maxBytes !== undefined && size.size > opts.maxBytes) {
        throw new Error(`the piece is over the ${opts.maxBytes} byte limit`);
      }
      return readFile(target);
    },
    async remove(objectPaths) {
      const targets = objectPaths.map(targetOf);
      await tidied();
      const failures: unknown[] = [];
      for (const target of targets) {
        try {
          await unlink(target);
        } catch (err) {
          // A piece that is not there is not an error; every other one is told after the rest were tried.
          if (!isNotFound(err)) failures.push(err);
        }
        // The empty folders of the file and of the account go with their last piece.
        for (const folder of [dirname(target), dirname(dirname(target))]) {
          try {
            await rmdir(folder);
          } catch (err) {
            // A folder that still holds another file, or is gone already, is as it should be; the rest is told below.
            if (!isFolderSettled(err)) failures.push(err);
          }
        }
      }
      if (failures.length > 0) throw failures[0];
    },
  };
}