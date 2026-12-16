/** Build only. This process owns a new in-memory cluster and never opens a user store. */
import { createRequire } from "node:module";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const [root, output] = process.argv.slice(2);
const load = createRequire(join(root, "apps", "sidecar", "package.json"));
// Only this offline builder uses a repeatable stream for initdb's catalog salts.
const crypto = load("node:crypto");
let counter = 0;
function fill(bytes) {
  for (let i = 0; i < bytes.length; i += 32) {
    const block = crypto.createHash("sha256").update(String(counter++)).digest();
    bytes.set(block.subarray(0, bytes.length - i), i);
  }
  return bytes;
}
globalThis.crypto.getRandomValues = fill;
const { PGlite } = load("@electric-sql/pglite");
const { PGDATA } = load("@electric-sql/pglite/basefs");
const { drizzle } = load("drizzle-orm/pglite");
const { migrate } = load("drizzle-orm/pglite/migrator");
const { readMigrationFiles } = load("drizzle-orm/migrator");
const config = {
  migrationsFolder: join(root, "packages", "db-mail", "drizzle"),
  migrationsSchema: "drizzle_mail",
};

// The catalog and the write-ahead log record the build clock. Keep the shipped bytes reproducible.
Date.now = () => Date.UTC(2026, 0, 1);
const pg = new PGlite();
await pg.waitReady;
await pg.exec("ALTER ROLE postgres PASSWORD NULL");
await migrate(drizzle(pg), config);
await pg.close();

const fs = pg.Module.FS;
const entries = [];
const contents = [];
function collect(dir) {
  for (const name of fs.readdir(dir).sort()) {
    if (name === "." || name === ".." || name.startsWith(".s.PGSQL.")) continue;
    const path = dir + "/" + name;
    const relative = path.slice(PGDATA.length + 1);
    const mode = fs.lstat(path).mode;
    if (fs.isDir(mode)) {
      entries.push([relative, null]);
      collect(path);
    } else if (fs.isFile(mode)) {
      const data = fs.readFile(path);
      entries.push([relative, data.length]);
      contents.push(data);
    } else throw new Error("Unexpected entry in the empty store");
  }
}
collect(PGDATA);
const journal = readMigrationFiles(config).map(({ folderMillis, hash }) => [folderMillis, hash]);
const header = Buffer.from(JSON.stringify({ journal, entries }) + "\n");
writeFileSync(output, gzipSync(Buffer.concat([header, ...contents])));
