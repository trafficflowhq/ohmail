/**
 * A FILE'S TILE, as data: what it is, what its line says and what a press does. Drawn from the list the engine
 * holds; nothing here fetches. A file's kind comes from its declared type, never its name.
 */
import {
  attachmentFaultClass,
  INLINE_IMAGE_SRC,
  isRasterMime,
  mimeEssence,
  type AttachmentFaultClass,
} from "@ohmail/client-engine";

export type FileLook = "image" | "pdf" | "text" | "other";

/** What can be looked at, and what only saves (the essence of the declared type). */
export function fileLookOf(mimeType: string): FileLook {
  const m = mimeEssence(mimeType);
  if (isRasterMime(m)) return "image";
  if (m === "application/pdf") return "pdf";
  // text/ with an empty subtype is malformed: it saves, it is no preview.
  if (m.startsWith("text/") && m.length > 5) return "text";
  return "other";
}

/** A picture the desktop's shell holds for this window, by the token it answered with and nothing else. */
const STAGED_SRC =
  /^(?:attachment-preview:\/\/localhost|http:\/\/attachment-preview\.localhost)\/[0-9a-f]{32}$/;

/** Bytes this device already holds, never an address a sender could have written: the one source a picture is drawn from. */
export const isHeldUrl = (url: string): boolean =>
  url.startsWith("blob:") || INLINE_IMAGE_SRC.test(url) || STAGED_SRC.test(url);

export interface FileOfList {
  readonly mimeType: string;
  readonly state: "idle" | "loading" | "ready" | "failed" | "too_large";
  readonly objectUrl?: string;
  readonly small?: string;
  readonly code?: string | null;
  readonly status?: number | null;
  readonly retryable?: boolean;
  readonly reasking?: boolean;
}

/** Where a picture is drawn from, on its tile and in the look: only a ready raster picture whose bytes are held here. */
export function thumbnailOf(item: FileOfList): string | null {
  return item.state === "ready" &&
    fileLookOf(item.mimeType) === "image" &&
    item.objectUrl != null &&
    isHeldUrl(item.objectUrl)
    ? item.objectUrl
    : null;
}

/** What a photo's tile is drawn from: the small picture of one a shell holds, else the photo itself. */
export function smallPictureOf(item: FileOfList): string | null {
  const own = item.state === "ready" && fileLookOf(item.mimeType) === "image" ? item.small : undefined;
  return own !== undefined && INLINE_IMAGE_SRC.test(own) ? own : thumbnailOf(item);
}

/** Is the file still on its way? A failure the engine asks again for by itself is not the end: nothing to press yet. */
export const isComing = (item: FileOfList): boolean => item.state === "loading" || item.reasking === true;

/** Nothing came for too long: a tile says that in two words, for its sentence names no side. */
export const fellSilent = (item: FileOfList): boolean => item.code === "timeout";

/** The sentence key of a file that did not arrive (`attachments.fault*`), from the fault's class alone. */
export const FAULT_KEY: Readonly<Record<AttachmentFaultClass, string>> = {
  ohmail: "faultOhmail",
  busy: "faultBusy",
  unreachable: "faultUnreachable",
  server_busy: "faultServerBusy",
  not_secured: "faultNotSecured",
  login_refused: "faultLoginRefused",
  reconnect: "faultReconnect",
  not_signed_in: "faultNotSignedIn",
  gone: "faultGone",
  refused: "faultRefused",
  offline: "faultOffline",
  signed_out: "faultSignedOut",
};

/**
 * What helps a file that did not arrive: asking again where that could work, signing in where the session ended,
 * nothing where nothing helps (the server refuses it here or reports a file gone without offering another try).
 */
export function faultOf(item: FileOfList): { key: string; way: "retry" | "signIn" | null } {
  const cls = attachmentFaultClass(item.code ?? null, item.status ?? null);
  // A retryable temporary answer (408 or 429) with no named code: our own sentence, manual retry.
  if (cls === "refused" && item.retryable === true && (item.status === 408 || item.status === 429)) {
    return { key: FAULT_KEY.ohmail, way: "retry" };
  }
  const way =
    cls === "signed_out"
      ? "signIn"
      : cls === "refused" || item.retryable === false || (cls === "gone" && item.retryable !== true)
        ? null
        : "retry";
  return { key: FAULT_KEY[cls], way };
}
