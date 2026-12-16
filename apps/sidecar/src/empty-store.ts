import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { MAIL_JOURNAL } from "@trafficflow/db/journal";
import { readMigrationFiles, type MigrationMeta } from "drizzle-orm/migrator";

declare const __OHMAIL_EMPTY_STORE__: string;

interface StoreHeader {
  journal: [number, string][];
  entries: [string, number | null][];
}

/** Only the desktop bundle pins a cluster. Check the entire image and journal before writing. */
export function readEmptyStore(): Buffer | undefined {
  if (typeof __OHMAIL_EMPTY_STORE__ === "undefined") return;
  const source = new URL("empty-store.gz", import.meta.url);
  let packed: Buffer;
  try {
    packed = readFileSync(source);
  } catch {
    return;
  }
  if (createHash("sha256").update(packed).digest("hex") !== __OHMAIL_EMPTY_STORE__) return;
  return packed;
}

export async function unpackEmptyStore(dir: string, packed: Buffer): Promise<boolean> {
  const bytes = gunzipSync(packed);
  let offset = bytes.indexOf(10) + 1;
  const { entries, journal } = JSON.parse(bytes.toString("utf8", 0, offset)) as StoreHeader;
  let migrations: MigrationMeta[];
  try {
    migrations = readMigrationFiles({ migrationsFolder: MAIL_JOURNAL.dir });
  } catch {
    // The ordinary migrator reports missing files at the same point as a source build.
    return false;
  }
  if (migrations.length !== journal.length || migrations.some(({ folderMillis, hash }, i) =>
    journal[i]![0] !== folderMillis || journal[i]![1] !== hash)) return false;

  // The unfinished marker stays in place through the normal migration checks and tree sync.
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let version: { path: string; data: Buffer } | undefined;
  for (const [name, size] of entries) {
    if (!name.split("/").every(part => /^[0-9a-zA-Z_.-]+$/.test(part) && part !== "." && part !== "..")) {
      throw new Error("Invalid path in the empty store");
    }
    const path = join(dir, name);
    if (size === null) {
      mkdirSync(path, { mode: 0o700 });
      continue;
    }
    const data = bytes.subarray(offset, offset + size);
    offset += size;
    if (name === "PG_VERSION") version = { path, data };
    else writeFileSync(path, data, { mode: 0o600, flag: "wx" });
  }
  if (!version || offset !== bytes.length) throw new Error("Incomplete empty store");
  writeFileSync(version.path, version.data, { mode: 0o600, flag: "wx" });
  return true;
}
