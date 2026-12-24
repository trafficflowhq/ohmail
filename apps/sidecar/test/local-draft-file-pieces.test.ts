import { randomBytes, randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StaticKeyProvider } from "@trafficflow/core";
import { draftFilePiecePath } from "@trafficflow/db";
import { draftFileStore, DraftFileLostError } from "@trafficflow/services";
import { localDraftFilePieces } from "../src/local-draft-file-pieces.js";

/**
 * THE SEALED PIECES OF A DRAFT'S FILES ON THIS COMPUTER: the desktop engine's own store where the Cloud has an
 * object store. Everything that reaches the disk is sealed by {@link draftFileStore} already, and only a path in
 * the shape `draftFilePiecePath` writes may name a file.
 */

/** Every read the store performs, so a refusal can be shown to happen before a byte is pulled. */
const reads: string[] = [];
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const real = actual.readFile as (path: string, options?: unknown) => Promise<Buffer>;
  return {
    ...actual,
    readFile: async (path: string, options?: unknown) => {
      reads.push(String(path));
      return real(path, options);
    },
  };
});

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ohmail-draft-file-pieces-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** The object path of one piece, as the store's own writer spells it. */
const piece = (accountId: string, id: string, n: number): string => draftFilePiecePath(accountId, id, n);
/** Where that piece lies under the test's folder. */
const onDisk = (accountId: string, id: string, n: number): string => join(dir, piece(accountId, id, n));

const gone = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT";
  }
};

/** Every file under the folder, as paths relative to it, in order. */
const under = async (root: string): Promise<string[]> => {
  const out: string[] = [];
  const walk = async (at: string): Promise<void> => {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) await walk(path);
      else out.push(relative(root, path));
    }
  };
  await walk(root);
  return out.sort();
};

/** The store over a local folder, with a key ring as the service's own test makes one. */
const world = async () => {
  const storage = localDraftFilePieces(dir);
  const store = draftFileStore(new StaticKeyProvider({ 1: randomBytes(32) }), storage);
  return { storage, store, accountId: randomUUID(), id: randomUUID(), key: await store.newKey() };
};

describe("a draft's files on this computer", () => {
  it("only sealed pieces reach the disk, and they open again", async () => {
    const { storage, store, accountId, id, key } = await world();
    const plain = [Buffer.from("the plain words of the first piece"), randomBytes(300)];
    const other = Buffer.from("the plain words of the second piece, sealed the same way");
    await store.put({ accountId, id, piece: 0 }, key, plain[0]!);
    await store.put({ accountId, id, piece: 1 }, key, other);
    expect(await under(dir)).toEqual([piece(accountId, id, 0), piece(accountId, id, 1)].sort());
    for (const path of await under(dir)) {
      const sealed = await readFile(join(dir, path));
      for (const words of [plain[0]!, other]) {
        expect(sealed.includes(words.subarray(0, 64))).toBe(false);
      }
    }
    expect(await store.get({ accountId, id, piece: 0 }, key)).toEqual(plain[0]);
    expect(await store.get({ accountId, id, piece: 1 }, key)).toEqual(other);
  });

  it("a swapped, a changed and a missing piece are gone for good", async () => {
    const { store, accountId, id, key } = await world();
    const at = (n: number) => ({ accountId, id, piece: n });
    const plain = [Buffer.from("the first piece's words"), Buffer.from("the second piece's words")];
    await store.put(at(0), key, plain[0]!);
    await store.put(at(1), key, plain[1]!);
    const [first, second] = [onDisk(accountId, id, 0), onDisk(accountId, id, 1)];
    const [one, two] = [await readFile(first), await readFile(second)];

    // Swapped: each opens under the other's place, and neither is what was stored.
    await writeFile(first, two);
    await writeFile(second, one);
    await expect(store.get(at(0), key)).rejects.toBeInstanceOf(DraftFileLostError);
    await expect(store.get(at(1), key)).rejects.toBeInstanceOf(DraftFileLostError);

    // Changed: one byte of the seal is not what was stored.
    await writeFile(first, one);
    await writeFile(second, two);
    const changed = Uint8Array.from(two);
    changed[0] = (changed[0] ?? 0) ^ 0xff;
    await writeFile(second, changed);
    await expect(store.get(at(1), key)).rejects.toBeInstanceOf(DraftFileLostError);

    // Missing: the folder answers "no such piece", and the store hears it as gone for good.
    await rm(second);
    await expect(store.get(at(1), key)).rejects.toBeInstanceOf(DraftFileLostError);

    // What was never touched still opens.
    expect(await store.get(at(0), key)).toEqual(plain[0]);
  });

  it("a path that is not a piece's is refused", async () => {
    const { storage, accountId, id } = await world();
    await storage.put(piece(accountId, id, 0), Buffer.from("a real piece"));
    const kept = onDisk(accountId, id, 0);
    for (const bad of ["../x", "kept/../../x", join(dir, "outside"), `${piece(accountId, id, 0)}/extra`]) {
      await expect(storage.put(bad, Buffer.from("no"))).rejects.toThrow();
      await expect(storage.download(bad)).rejects.toThrow();
      await expect(storage.remove([bad])).rejects.toThrow();
    }
    // A refused path in a list refuses the whole list, and touches what is already there.
    await expect(storage.remove([piece(accountId, id, 0), "../x"])).rejects.toThrow();
    expect(await under(dir)).toEqual([piece(accountId, id, 0)]);
    expect(await readFile(kept)).toEqual(Buffer.from("a real piece"));
  });

  it("a failed write leaves the earlier piece and no temporary file", async () => {
    const { storage, accountId, id } = await world();
    await storage.put(piece(accountId, id, 0), Buffer.from("the first piece"));
    // The second target becomes a folder with a file in it: nothing can be renamed over it.
    const blocked = onDisk(accountId, id, 1);
    await mkdir(blocked, { recursive: true });
    await writeFile(join(blocked, "blocker"), "in the way");
    await expect(storage.put(piece(accountId, id, 1), Buffer.from("the second"))).rejects.toThrow();
    expect(await readFile(onDisk(accountId, id, 0))).toEqual(Buffer.from("the first piece"));
    expect((await readdir(dirname(onDisk(accountId, id, 0)))).sort()).toEqual(["0", "1"]);
  });

  it("a removal that fails says so and still removes the others; the empty folders go", async () => {
    const { storage, accountId } = await world();
    const [fileA, fileB] = [randomUUID(), randomUUID()];
    await storage.put(piece(accountId, fileA, 0), Buffer.from("a zero"));
    await storage.put(piece(accountId, fileA, 1), Buffer.from("a one"));
    await storage.put(piece(accountId, fileB, 0), Buffer.from("b zero"));
    // A folder stands where a piece should be, so its removal cannot go through.
    const blocked = join(dir, piece(accountId, fileA, 1));
    await rm(blocked, { force: true });
    await mkdir(blocked, { recursive: true });
    await expect(storage.remove([piece(accountId, fileA, 0), piece(accountId, fileA, 1), piece(accountId, fileB, 0)])).rejects.toThrow();
    // The others went, the failed one stayed.
    expect(await gone(onDisk(accountId, fileA, 0))).toBe(true);
    expect(await gone(onDisk(accountId, fileB, 0))).toBe(true);
    expect((await stat(blocked)).isDirectory()).toBe(true);
    // The folder of the file that went whole is gone with its last piece; the account's stays, its file A still under it.
    expect(await gone(join(dir, "kept", fileB))).toBe(true);
    expect((await stat(join(dir, "kept", accountId))).isDirectory()).toBe(true);
    // With the way cleared, the rest goes and the folders go with it.
    await rm(blocked, { recursive: true, force: true });
    await storage.remove([piece(accountId, fileA, 1), piece(accountId, fileA, 0)]);
    expect(await gone(join(dir, "kept", fileA))).toBe(true);
    expect(await gone(join(dir, "kept", accountId))).toBe(true);
  });

  it("a piece over the limit is not read", async () => {
    const { storage, accountId, id } = await world();
    const path = piece(accountId, id, 0);
    const bytes = randomBytes(4096);
    await storage.put(path, bytes);
    reads.length = 0;
    await expect(storage.download(path, { maxBytes: 1024 })).rejects.toThrow(/limit/);
    expect(reads).toEqual([]);
    expect(await storage.download(path, { maxBytes: 8192 })).toEqual(bytes);
    expect(reads).toEqual([onDisk(accountId, id, 0)]);
  });

  it("what a write left behind when the program ended goes with the next start, and nothing else does", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ohmail-pieces-left-"));
    try {
      const [account, id] = [randomUUID(), randomUUID()];
      await localDraftFilePieces(dir).put(draftFilePiecePath(account, id, 0), new Uint8Array([1]));
      const folder = join(dir, "kept", account, id);
      await writeFile(join(folder, `unfinished-${randomUUID()}`), "half");
      await writeFile(join(folder, "unfinished-notes"), "not ours");
      await localDraftFilePieces(dir).put(draftFilePiecePath(account, id, 1), new Uint8Array([2]));
      expect((await readdir(folder)).sort()).toEqual(["0", "1", "unfinished-notes"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});