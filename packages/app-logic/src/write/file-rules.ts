/**
 * A LETTER'S FILES, THE RULES: the ceiling a letter states, and the two commits (a pick, a quality move), each over
 * the list as it stands. The hook that drives them is `files.ts`.
 */
import type { ComposeAttachment } from "@ohmail/wire";
import {
  composeAttachCap,
  composeAttachCapBinding,
  type ComposeAttachCapBinding,
  type ImageQualityLevel,
} from "@ohmail/client-engine";

import { base64Bytes, sizeOfFile } from "./server-file.js";

export { IMAGE_QUALITY_LEVELS, type ImageQualityLevel } from "@ohmail/client-engine";
export { base64Bytes, isOnServer, serverFileOf, sizeOfFile } from "./server-file.js";

/** How pictures go. `none`: as picked, and no quality is offered. */
export interface PicturesPort {
  level(): ImageQualityLevel;
  setLevel(level: ImageQualityLevel): void;
  /** The bytes to attach at `level`: the input itself when nothing was gained. */
  compress(file: Blob, level: ImageQualityLevel): Promise<{ blob: Blob; contentType: string }>;
}
export type Pictures = PicturesPort | "none";

/** A host-held file. Its metadata is available before the letter asks for bytes. */
export interface DroppedFile {
  readonly name: string;
  readonly size: number;
  readonly type: string;
  readonly state: "ok" | "too_large" | "unreadable" | "folder";
  /** The reader checks the receiving letter before asking for each chunk. */
  read(signal?: AbortSignal, stillHere?: () => boolean): Promise<File>;
}

/** A folder let go over the letter: it is named in what is said, and nothing of it is read. */
export const folderDropped = (name: string): DroppedFile => ({
  name,
  size: 0,
  type: "",
  state: "folder",
  read: () => Promise.reject(new Error("ohmail: a folder is no file")),
});

/**
 * What the window can carry in one send: `strict`, the hosted request's own bound; `mailbox`, no bound of its own
 * (the mailbox's announcement governs); a number, that window's bound.
 */
export type SendSurface = "strict" | "mailbox" | number;

export interface LetterCap {
  readonly bytes: number;
  readonly binding: ComposeAttachCapBinding;
}

/** The ceiling a letter states and enforces: the smaller of the window's and the sending mailbox's. */
export function letterCap(mailboxMax: number | null, surface: SendSurface): LetterCap {
  const s = surface === "strict" ? undefined : surface === "mailbox" ? null : surface;
  return { bytes: composeAttachCap(mailboxMax, s), binding: composeAttachCapBinding(mailboxMax, s) };
}

export function totalBytes(items: readonly ComposeAttachment[]): number {
  return items.reduce((n, a) => n + sizeOfFile(a), 0);
}

export const same = (a: ComposeAttachment, b: ComposeAttachment): boolean =>
  a.filename === b.filename && a.contentBase64 === b.contentBase64;

export interface Picked {
  readonly attachment: ComposeAttachment;
  readonly bytes: number;
  readonly originalBytes: number;
  readonly compressed: boolean;
}

/** Reproject the pick against the current list and ceiling, refusing staged files that no longer fit. */
export function remainingRoom(
  list: readonly ComposeAttachment[],
  cap: number,
  picked: Picked[],
  refuse: (cap: number, filename: string) => void,
): number {
  let remaining = cap - totalBytes(list);
  for (let i = 0; i < picked.length;) {
    if (picked[i]!.bytes <= remaining) {
      remaining -= picked[i]!.bytes;
      i += 1;
    } else {
      const [removed] = picked.splice(i, 1);
      refuse(cap, removed!.attachment.filename);
    }
  }
  return remaining;
}

export interface Admitted {
  /** The list to commit; the same array as `latest` when nothing was added. */
  readonly list: readonly ComposeAttachment[];
  /** The ceiling a file was refused under, or null. */
  readonly refusedAt: number | null;
  readonly refusedNames: readonly string[];
  /** The names skipped as already on the letter. */
  readonly twice: readonly string[];
  /** What the shrink saved on the files added: the two totals, or null. */
  readonly saved: { readonly from: number; readonly to: number } | null;
}

/** What the last pick or quality move said; every refusal is said, none stands in for another. */
export interface FilesNotes {
  readonly refusedAt: number | null;
  readonly refusedNames: readonly string[];
  readonly unreadable: readonly string[];
  readonly dropUnreadable: boolean;
  /** Folders let go over the letter. */
  readonly folders: readonly string[];
  readonly twice: readonly string[];
  readonly saved: { readonly from: number; readonly to: number } | null;
  /** A quality move kept a picture's size, under this ceiling. */
  readonly qualityKept: number | null;
  /** The quality moved while files stood on the letter: what the move does and does not touch. */
  readonly scope: boolean;
}

/** THE COMMIT of a pick, against the list as it stands now: twins skipped, the ceiling held, in pick order. */
export function admit(
  latest: readonly ComposeAttachment[],
  picked: readonly Picked[],
  cap: number,
): Admitted {
  let running = totalBytes(latest);
  const added: ComposeAttachment[] = [];
  const twice: string[] = [];
  let refusedAt: number | null = null;
  const refusedNames: string[] = [];
  let from = 0;
  let to = 0;
  for (const p of picked) {
    if ([...latest, ...added].some((a) => same(a, p.attachment))) {
      twice.push(p.attachment.filename);
      continue;
    }
    if (running + p.bytes > cap) {
      refusedAt = cap;
      refusedNames.push(p.attachment.filename);
      continue;
    }
    added.push(p.attachment);
    running += p.bytes;
    if (p.compressed) {
      from += p.originalBytes;
      to += p.bytes;
    }
  }
  return {
    list: added.length > 0 ? [...latest, ...added] : latest,
    refusedAt,
    refusedNames,
    twice,
    saved: from > 0 ? { from, to } : null,
  };
}

export interface Requalified {
  readonly list: readonly ComposeAttachment[];
  /** A re-encode would have crossed the ceiling, so that file kept its bytes. */
  readonly kept: boolean;
  readonly saved: { readonly from: number; readonly to: number } | null;
}

/**
 * THE COMMIT of a quality move over the list as it stands now: twins of the targets collapse first, then shrinks
 * land (they only make room), then grows in list order while the whole list stays under the ceiling.
 */
export function requalified(
  latest: readonly ComposeAttachment[],
  replacements: ReadonlyMap<ComposeAttachment, Picked>,
  cap: number,
): Requalified {
  const targetOf = (a: ComposeAttachment): ComposeAttachment => replacements.get(a)?.attachment ?? a;
  const seen = new Set<string>();
  const rows: ComposeAttachment[] = [];
  for (const a of latest) {
    const t = targetOf(a);
    const key = `${t.filename}\u0000${t.contentBase64}`;
    // A file kept on the server has no bytes here: its name alone makes no twin.
    if (t.contentBase64 !== "" && seen.has(key)) continue;
    seen.add(key);
    rows.push(a);
  }
  const delta = (a: ComposeAttachment, bytes: number): number => bytes - base64Bytes(a.contentBase64);
  let total = totalBytes(rows);
  const landed = new Set<ComposeAttachment>();
  for (const a of rows) {
    const r = replacements.get(a);
    if (r && delta(a, r.bytes) <= 0) {
      landed.add(a);
      total += delta(a, r.bytes);
    }
  }
  let kept = false;
  for (const a of rows) {
    const r = replacements.get(a);
    if (!r || landed.has(a)) continue;
    if (total + delta(a, r.bytes) <= cap) {
      landed.add(a);
      total += delta(a, r.bytes);
    } else kept = true;
  }
  let from = 0;
  let to = 0;
  const list = rows.map((a) => {
    const r = replacements.get(a);
    if (!r || !landed.has(a)) return a;
    if (r.compressed) {
      from += r.originalBytes;
      to += r.bytes;
    }
    return r.attachment;
  });
  const unchanged = list.length === latest.length && list.every((a, i) => a === latest[i]);
  return { list: unchanged ? latest : list, kept, saved: from > 0 ? { from, to } : null };
}

/** Bytes to base64, with no `data:` prefix. */
export function readAsBase64(file: Blob, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const reader = new FileReader();
    const retire = (): void => signal?.removeEventListener("abort", abort);
    const abort = (): void => {
      retire();
      reject(signal?.reason);
      reader.abort();
    };
    reader.onerror = () => {
      retire();
      reject(reader.error ?? new Error("read failed"));
    };
    reader.onload = () => {
      retire();
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : "");
    };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      reader.readAsDataURL(file);
    } catch (error) {
      retire();
      reject(error);
    }
  });
}
