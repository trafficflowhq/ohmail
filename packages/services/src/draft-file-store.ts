import { randomBytes } from "node:crypto";
import { draftFilePiecePath, DRAFT_FILE_PIECE_BYTES, type DraftFilePieces } from "@trafficflow/db";
import type { AttachmentStagingStorage } from "@trafficflow/db/cloud";
import type { KeyProvider } from "./auth/crypto.js";
import { openBytes, SEAL_KEY_BYTES, sealBytes } from "./sealed-bytes.js";

/**
 * A DRAFT'S FILE IN THE STORE (mail 0257). One random key a file, wrapped by the key ring as a mailbox password is, so a
 * rotation re-wraps the key and never touches the bytes. Each piece is bound to its account, file and position. Nothing
 * unsealed reaches the store, and the store gives nobody an address for it.
 */

/** A file's key as its row holds it. */
export interface WrappedFileKey {
  dekEnc: string;
  dekKeyVersion: number;
}

export interface FilePlace {
  accountId: string;
  id: string;
  piece: number;
}

/** A piece that is gone for good, or is not what was stored: no later try brings it back. A store that is away is not this. */
export class DraftFileLostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DraftFileLostError";
  }
}

/** The store's own "not there". One of the two says it in the body of a 400. */
const isMissing = (err: unknown): boolean => {
  const { status, message } = err as { status?: unknown; message?: unknown };
  return status === 404 || (status === 400 && typeof message === "string" && /"statusCode"\s*:\s*"?404/.test(message));
};

export interface DraftFileStore {
  newKey(): Promise<WrappedFileKey>;
  /** Stores one piece; the same piece again replaces itself. */
  put(at: FilePlace, key: WrappedFileKey, bytes: Uint8Array): Promise<void>;
  /** One piece's own bytes; {@link DraftFileLostError} when it is missing, moved or changed. */
  get(at: FilePlace, key: WrappedFileKey): Promise<Buffer>;
  remove(accountId: string, id: string, pieces: number): Promise<void>;
}

/** The nonce before and the tag after a piece. */
const SEAL_BYTES = 28;

const placeOf = (at: FilePlace): string => `ohmail/draft-file/1\n${at.accountId}\n${at.id}\n${at.piece}`;

export function draftFileStore(
  kp: KeyProvider,
  storage: Pick<AttachmentStagingStorage, "download" | "remove"> & { put?: DraftFilePieces["put"] },
): DraftFileStore {
  const put = storage.put;
  if (!put) throw new Error("this file store takes no files from the server");
  const withKey = async <T>(key: WrappedFileKey, use: (plain: Buffer) => T | Promise<T>): Promise<T> => {
    const plain = Buffer.from(await kp.decrypt(key.dekEnc, key.dekKeyVersion), "base64");
    try {
      return await use(plain);
    } finally {
      plain.fill(0);
    }
  };
  const pathOf = (at: FilePlace): string => draftFilePiecePath(at.accountId, at.id, at.piece);
  return {
    async newKey() {
      const key = randomBytes(SEAL_KEY_BYTES);
      try {
        const wrapped = await kp.encrypt(key.toString("base64"));
        return { dekEnc: wrapped.ciphertext, dekKeyVersion: wrapped.keyVersion };
      } finally {
        key.fill(0);
      }
    },
    async put(at, key, bytes) {
      const sealed = await withKey(key, (plain) => sealBytes(plain, placeOf(at), bytes));
      await put.call(storage, pathOf(at), sealed);
    },
    async get(at, key) {
      const sealed = await storage.download(pathOf(at), { maxBytes: DRAFT_FILE_PIECE_BYTES + SEAL_BYTES })
        .catch((err: unknown) => { throw isMissing(err) ? new DraftFileLostError("the store has no such piece") : err; });
      return withKey(key, (plain) => {
        try {
          return openBytes(plain, placeOf(at), sealed);
        } catch {
          throw new DraftFileLostError("a stored piece does not open");
        }
      });
    },
    remove: (accountId, id, pieces) =>
      storage.remove(Array.from({ length: pieces }, (_, piece) => draftFilePiecePath(accountId, id, piece))),
  };
}
