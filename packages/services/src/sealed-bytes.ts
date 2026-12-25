import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM OVER ONE PIECE OF A FILE, as every kept file is sealed: a random nonce first, the tag last, and the place
 * the piece belongs to as additional data, so bytes moved to another place do not open. Keys are the caller's; a server
 * wraps each with its key ring.
 */
const AES = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;
export const SEAL_KEY_BYTES = 32;

export function sealBytes(key: Buffer, place: string, bytes: Uint8Array): Buffer {
  const iv = randomBytes(IV_BYTES);
  const c = createCipheriv(AES, key, iv);
  c.setAAD(Buffer.from(place, "utf8"));
  return Buffer.concat([iv, c.update(bytes), c.final(), c.getAuthTag()]);
}

/** Throws when the bytes are not whole, not under this key or not of this place. */
export function openBytes(key: Buffer, place: string, sealed: Uint8Array): Buffer {
  if (key.byteLength !== SEAL_KEY_BYTES || sealed.byteLength < IV_BYTES + TAG_BYTES) {
    throw new Error("a sealed piece is not whole");
  }
  const d = createDecipheriv(AES, key, sealed.subarray(0, IV_BYTES));
  d.setAAD(Buffer.from(place, "utf8"));
  d.setAuthTag(sealed.subarray(sealed.byteLength - TAG_BYTES));
  return Buffer.concat([d.update(sealed.subarray(IV_BYTES, sealed.byteLength - TAG_BYTES)), d.final()]);
}
