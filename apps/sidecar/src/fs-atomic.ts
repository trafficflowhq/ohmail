import { closeSync, fsyncSync, ftruncateSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { open, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * STAGE AND RENAME — the one atomic write this process has, in one place.
 *
 * A file written in place is torn by any interruption, and every file here is one the next launch
 * depends on: a sealed credential, the door's private key, the provider store. Rename is atomic
 * within a directory, so a reader sees the previous complete file or the new complete file and
 * never a prefix of either. The mode goes on the TEMPORARY file rather than after the rename: a
 * private key must not exist at the final path in a readable mode, not even for a moment.
 */

/** The staging name. Per-process, so two launches writing one path cannot share a temp file. */
function tempFor(path: string): string {
  return `${path}.${process.pid}.tmp`;
}

/**
 * Remove what a process stopped between staging and rename left beside these files. The next launch
 * has another pid and never meets such a file again, and it holds what the file itself would hold.
 * Only under the directory's lock. One that cannot be removed now is left to the next launch.
 */
export function removeStagedLeftovers(dir: string, names: readonly string[]): void {
  let entries: string[];
  try { entries = readdirSync(dir); } catch { return; }
  for (const entry of entries) {
    const name = entry.replace(/\.\d+\.tmp$/, "");
    if (name === entry || !names.includes(name)) continue;
    try { unlinkSync(join(dir, entry)); } catch { /* the next launch tries again */ }
  }
}

/** How long a refused rename is waited for on Windows, try by try. */
const HELD_WAITS_MS = [20, 40, 80] as const;

/**
 * Rename, and on Windows try again for a moment: a program reading the file there (a virus scanner,
 * a backup) has the rename refused until it lets go. Everywhere else a refusal is an answer.
 */
function renameOverSync(from: string, to: string): void {
  for (const wait of process.platform === "win32" ? HELD_WAITS_MS : []) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      if (!["EPERM", "EACCES", "EBUSY"].includes((err as NodeJS.ErrnoException).code ?? "")) throw err;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
  }
  renameSync(from, to);
}

/**
 * The synchronous form — the seal and the LAN door's identity. Throws what the write throws.
 * Flushed as {@link writeAtomicFileSynced} is: a power cut that undid an unflushed seal brought back
 * a token pair the server had already rotated, and the next launch was swept as a thief.
 */
export function writeAtomic(path: string, contents: string, mode: number): void {
  const tmp = tempFor(path);
  try {
    const fd = openSync(tmp, "w", mode);
    try {
      writeFileSync(fd, contents, "utf8");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameOverSync(tmp, path);
  } catch (err) {
    // The target is untouched — a refused rename is the whole point — so all that is owed is the
    // staging file, removed here rather than left in the data directory for every failed write.
    try { unlinkSync(tmp); } catch { /* nothing to clean up */ }
    throw err;
  }
  syncDirectorySync(dirname(path));
}

/** {@link writeAtomic}, left out where the file says the same already: nothing waits for the disk then. */
export function writeAtomicIfNew(path: string, contents: string, mode: number): void {
  try {
    if (readFileSync(path, "utf8") === contents) return;
  } catch { /* absent or unreadable: written below */ }
  writeAtomic(path, contents, mode);
}

/** The same, on the promises API, for a caller already inside an async write path. */
export async function writeAtomicFile(path: string, contents: string, mode: number): Promise<void> {
  const tmp = tempFor(path);
  await writeFile(tmp, contents, { encoding: "utf8", mode });
  try {
    await rename(tmp, path);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

/**
 * The same, with the staged bytes flushed to the disk BEFORE the rename — for a file whose loss
 * on a power cut is a person's lost work (the window's queued changes), not a re-derivable cache.
 * Without the flush a rename can reach the disk ahead of the data it names. The directory is
 * flushed AFTER it: the rename is an entry in the directory, and until that entry is on the disk
 * a power cut brings back the previous file.
 */
export async function writeAtomicFileSynced(path: string, contents: string, mode: number): Promise<void> {
  const tmp = tempFor(path);
  try {
    const fh = await open(tmp, "w", mode);
    try {
      await fh.writeFile(contents, "utf8");
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmp, path);
    await syncDirectory(dirname(path));
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

/**
 * Remove a file so the removal survives a power cut: the unlink is an entry in the directory too,
 * and until the directory is flushed the previous file comes back. An absent file is already
 * removed, and the directory is flushed either way, since an earlier removal may not be yet.
 */
export async function removeFileSynced(path: string): Promise<void> {
  await unlink(path).catch((err: NodeJS.ErrnoException) => { if (err.code !== "ENOENT") throw err; });
  await syncDirectory(dirname(path));
}

/**
 * {@link removeFileSynced}, synchronously, for a caller that must remove before its first await.
 * The file is emptied and flushed first: Windows cannot flush the directory, so an unlink a power
 * cut undoes there brings back an empty file, never its contents. Emptying is best effort.
 */
export function removeAtomic(path: string): void {
  try {
    const fd = openSync(path, "r+");
    try {
      ftruncateSync(fd, 0);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch { /* absent, or not writable: the unlink below still decides */ }
  try {
    unlinkSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  syncDirectorySync(dirname(path));
}

/**
 * Flush a directory's entries. Windows cannot open a directory for a flush, so there the file's
 * own flush stands alone. A filesystem with no directory flush (EINVAL, ENOTSUP) has nothing more
 * to give; any other refusal fails the write, so the caller is not told a change is kept.
 */
async function syncDirectory(dir: string): Promise<void> {
  if (process.platform === "win32") return;
  const handle = await open(dir, "r");
  try {
    await handle.sync();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "EINVAL" && code !== "ENOTSUP") throw err;
  } finally {
    await handle.close();
  }
}

/** {@link syncDirectory}, synchronously, on the same terms. */
function syncDirectorySync(dir: string): void {
  if (process.platform === "win32") return;
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "EINVAL" && code !== "ENOTSUP") throw err;
  } finally {
    closeSync(fd);
  }
}
