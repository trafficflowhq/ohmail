import type { ComposeAttachment } from "@ohmail/wire";

/** What an attached file is on the account's server, for the letter of one editor (`slot`). */
export interface ServerFile {
  readonly slot: string;
  readonly id: string;
  readonly sizeBytes: number;
  /** This window has its bytes too; otherwise the attachment carries none, and only the server does. */
  readonly here: boolean;
  /** Of the whole file; known once the server has it whole. */
  readonly contentSha256?: string;
}

/** By the attached object itself, as a forwarded original is (`forwardSourceOf`): never by a name. */
const known = new WeakMap<ComposeAttachment, ServerFile>();

export const serverFileOf = (file: ComposeAttachment): ServerFile | undefined => known.get(file);
export const isOnServer = (file: ComposeAttachment, as: ServerFile): void => void known.set(file, as);

/** Decoded byte length of a base64 string, without decoding it. */
export function base64Bytes(b64: string): number {
  if (b64.length === 0) return 0;
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - padding;
}

/** A file's size, whether its bytes are in this window or not. */
export const sizeOfFile = (file: ComposeAttachment): number => {
  const it = known.get(file);
  return it !== undefined && !it.here ? it.sizeBytes : base64Bytes(file.contentBase64);
};
