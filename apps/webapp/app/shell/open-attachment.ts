/**
 * An attachment, on a desktop where `<a download>` is answered "no". Pressing an attachment did
 * NOTHING — no error, no log line. The web client mints a `blob:` URL and clicks a hidden
 * `<a download>` (`attachments.ts#saveObjectUrl`); the `download` attribute asks the webview to
 * turn the navigation into a download, and a webview with no download handler CANCELS it. Not the
 * CSP (downloads consult no policy), not a permission (nothing was invoked), not the link
 * interceptor (the download is cancelled a layer below where the click is judged).
 */

/**
 * The shape: the window names a part by its id and the shell does the rest — the engine streams it
 * once into a staging file the shell names and holds, and the shell shows that file in the in-app
 * preview and copies it into Downloads. A save moves no byte through this window; a PDF's preview and
 * a picture drawn in the letter read their bytes out of that hold. There is no command that
 * writes bytes the window chose and opens them (the old `open_attachment`, removed). Off everywhere
 * except the one build that needs it: {@link enableDesktopAttachments} is called by the desktop
 * entry point of the engine-bearing build and nothing else — the web app keeps browser semantics;
 * the preview arms nothing (a build-time literal removes the call, and `scripts/scan-artifact.mjs`
 * reads the emitted bytes both ways).
 */

import { MutationRejectedError, retryAfterIn, type StagedPreview } from "@ohmail/client-engine";
import type { FileShell, SaveRefusal } from "./attachments";

export type { SaveRefusal };

/**
 * The shell command that saves one attachment into the PERSON'S Downloads folder.
 *
 * The download and the open are different acts and this app had only the second: pressing an
 * attachment wrote the file under the app's own directory and handed it to the platform viewer, so
 * an image opened in Preview, nothing arrived in `~/Downloads`, and "Download all" had no desktop
 * meaning. This is the DOWNLOAD — what `<a download>` does in a browser, performed by the shell
 * because a webview with no download handler cancels the navigation. `engine.rs` owns every part
 * of the path, including the `name (2).ext` numbering that keeps a save from overwriting.
 */
export const SAVE_ATTACHMENT_COMMAND = "save_attachment";

/**
 * The shell commands of a held FILE, by id. The shell stages the part on disk and answers its token, with
 * the address on its own preview scheme for an image, or the text under its cap
 * (`src-tauri/src/attachment_preview.rs`). The read answers the held file's raw bytes; the release removes it.
 */
export const STAGE_PREVIEW_COMMAND = "stage_attachment_preview";
export const READ_PREVIEW_COMMAND = "read_attachment_preview";
export const RELEASE_PREVIEW_COMMAND = "release_attachment_preview";

/**
 * Whether this window hands files to the operating system instead of downloading them.
 *
 * A module-level flag rather than a probe for `__TAURI_INTERNALS__`, for the reason
 * `open-external.ts` gives: the probe cannot tell the two desktop artifacts apart, because the
 * runtime defines that object in the preview too. The build that has the command says so.
 */
let armed = false;

/** Switch the handoff on. Called once, from the engine-bearing desktop build's entry point. */
export function enableDesktopAttachments(): void {
  armed = true;
}

/** Whether the desktop's shell handoffs are armed. Read by the seam and by the suite. */
export function desktopAttachmentsEnabled(): boolean {
  return armed;
}

interface TauriInternals {
  invoke(command: string, payload?: Record<string, unknown>): Promise<unknown>;
}

/*
 * Why the shell would not save, as the one fact the press can say, is the file door's own word (`SaveRefusal`).
 * The shell's own words are a diagnostic (they carry an OS error), so they go to the console and a closed set
 * reaches the screen: this computer names no Downloads folder (a Linux profile with no user-dirs entry), or the
 * file was not saved.
 */

/** The shell's refusal, read by its one stable phrase (`engine.rs#downloads_root`). */
export function saveRefusalOf(err: unknown): SaveRefusal {
  const text = typeof err === "string" ? err : err instanceof Error ? err.message : "";
  return text.includes("named no Downloads folder") ? "no-downloads-folder" : "not-saved";
}

/** The engine's refusal of the part itself, as the shell relays it: `{ status, code, message, retryable, retryAfter }`. */
function engineRefusalOf(err: unknown): MutationRejectedError | null {
  const e = err as { status?: unknown; code?: unknown; message?: unknown; retryable?: unknown; retryAfter?: unknown } | null;
  if (typeof e !== "object" || e === null || typeof e.status !== "number") return null;
  return new MutationRejectedError(typeof e.message === "string" ? e.message : "this attachment could not be fetched", {
    status: e.status, code: typeof e.code === "string" ? e.code : null, retryable: e.retryable === true,
    retryAfterMs: typeof e.retryAfter === "string" ? retryAfterIn(e.retryAfter) : null,
  });
}

/** Base64 to bytes, without a binary string of the whole text. */
export function bytesOf64(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** A command's raw answer: a buffer, or a list of numbers where this page's policy sent it the long way round. */
function rawBytes(answer: unknown): Uint8Array {
  // By its tag: a buffer of another frame's is none of this one's class.
  if (Object.prototype.toString.call(answer) === "[object ArrayBuffer]") return new Uint8Array(answer as ArrayBuffer);
  if (Array.isArray(answer)) return Uint8Array.from(answer as number[]);
  throw new Error("ohmail: the shell's answer is not a file");
}

/**
 * Ask the shell to fetch one attachment and hold it, BY ITS ID, and answer what the engine
 * holds for it ({@link StagedPreview}). A refusal of the part itself is THROWN as the engine's
 * refusal, so the overlay says what a fetch refusal would; anything else is thrown as it came.
 */
export async function stageAttachmentPreview(attachmentId: string, mimeType: string): Promise<StagedPreview> {
  const host = globalThis as { __TAURI_INTERNALS__?: Partial<TauriInternals> };
  const internals = host.__TAURI_INTERNALS__;
  if (typeof internals?.invoke !== "function") throw new Error("ohmail: there is no shell to stage this preview");
  const shell = internals as TauriInternals;
  let answer: { url?: unknown; token?: unknown; size?: unknown; text64?: unknown; tooLarge?: unknown };
  try {
    answer = (await shell.invoke(STAGE_PREVIEW_COMMAND, { attachmentId, mimeType })) as typeof answer;
  } catch (err) {
    throw engineRefusalOf(err) ?? (err instanceof Error ? err : new Error(String(err)));
  }
  if (typeof answer?.token !== "string" || typeof answer.size !== "number") {
    throw new Error("ohmail: the shell's preview answer is not one this window reads");
  }
  const { token, size } = answer as { token: string; size: number };
  const held = {
    size,
    release: () => {
      void shell.invoke(RELEASE_PREVIEW_COMMAND, { token }).catch((err) => console.error("ohmail: a preview was not released", err));
    },
    read: async () => new Blob([rawBytes(await shell.invoke(READ_PREVIEW_COMMAND, { token })) as BlobPart]),
  };
  if (typeof answer.url === "string") return { kind: "url", url: answer.url, ...held };
  if (typeof answer.text64 === "string") {
    return { kind: "text", text: new Blob([bytesOf64(answer.text64) as BlobPart], { type: "application/octet-stream" }), ...held };
  }
  return { kind: answer.tooLarge === true ? "too_large" : "file", ...held };
}

/**
 * Ask the shell to save one attachment into the user's Downloads folder, BY ITS ID: the shell copies the
 * file it holds for this window ({@link stageAttachmentPreview}), so nothing is fetched and no byte enters
 * this window. Answers `true` when it landed, `false` when there is no shell here, and the refusal when the
 * shell would not save — which the press says (`AttachmentsChrome`).
 */
export async function saveAttachmentToDownloads(attachmentId: string, filename: string): Promise<true | false | SaveRefusal> {
  const host = globalThis as { __TAURI_INTERNALS__?: Partial<TauriInternals> };
  const internals = host.__TAURI_INTERNALS__;
  if (typeof internals?.invoke !== "function") return false;
  try {
    await (internals as TauriInternals).invoke(SAVE_ATTACHMENT_COMMAND, { attachmentId, filename });
    return true;
  } catch (err) {
    const why = saveRefusalOf(err);
    console.error(`ohmail: the shell would not save a file (${why})`);
    return why;
  }
}

/** The handoffs, as the file door takes a host's shell. */
const DESKTOP_SHELL: FileShell = { save: saveAttachmentToDownloads, stage: stageAttachmentPreview };

/**
 * THIS WINDOW'S SHELL AS ITS HOST HANDS IT TO THE FILE DOOR: the two handoffs where the window is armed, `"none"`
 * everywhere else (a browser tab, the preview build). The door reads no flag: whoever mounts it hands it this.
 */
export function desktopFileShell(): FileShell | "none" {
  return armed ? DESKTOP_SHELL : "none";
}
