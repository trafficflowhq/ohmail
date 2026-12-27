/**
 * SAVING A LETTER'S FILE FROM THE SHELL. The page names the part and the name its sender gave it; nothing else of
 * the page's is trusted. Native takes the file it holds for the page (`file-hold.ts`, fetched through the HTTP door
 * itself), so the bytes never pass through the page. They are
 * written under a random name in the app's own cache, the system's own picker asks the person where they go (the
 * Storage Access Framework's create-document, the document picker's export), and the cached copy is removed whatever
 * the picker answered. Nothing is ever written to a path this side composes from the sender's words.
 *
 * Imports nothing native: the files and the picker are handed in (`file-save-native.ts`), so the suite holds it.
 */
import type { FileSaved, Requests } from "./bridge-kinds";
import { isAttachmentId } from "./bridge-kinds";
import { pieceBytes } from "./framing";
import type { HttpDoor } from "./http-door";

export interface FileSaveDeps {
  /** The door's own file read: the part's bytes exactly as the server sent them (`HttpDoor.file`). */
  readonly http: Pick<HttpDoor, "file">;
  /** Writes the bytes under a fresh random name in the app's cache; answers where. */
  readonly cache: (bytes: Uint8Array) => Promise<string>;
  /** The system's own picker, asked to put the cached file where the person chooses, under `name`. */
  readonly pick: (cached: string, name: string, mime: string) => Promise<"saved" | "cancelled">;
  readonly remove: (cached: string) => Promise<void>;
}

/** The longest name offered to the picker, in characters; the extension is kept within it. */
export const NAME_MAX = 120;
const FALLBACK = "attachment";
/** Control characters, and the marks that turn text around (a name like `invoice‮fdp.exe`). */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/g;

/**
 * The sender's name for a file, made a plain name: the last segment only (no folder, either slash), no control or
 * direction characters, no leading dots, within {@link NAME_MAX} with its extension kept. Never empty.
 */
export function cleanFileName(raw: string): string {
  const last = raw.split(/[\\/]/).pop() ?? "";
  let name = last.replace(UNSAFE, "").replace(/\s+/g, " ").trim().replace(/^[. ]+/, "").trim();
  if (name === "" || name === "." || name === "..") return FALLBACK;
  if (name.length > NAME_MAX || (pieceBytes(name) ?? 0) > PICKER_MAX_BYTES) {
    // two pieces for one letter may spell a fitting name in one: try the composed spelling before cutting
    const composed = name.normalize("NFC");
    if (composed.length <= NAME_MAX && (pieceBytes(composed) ?? Infinity) <= PICKER_MAX_BYTES) return composed;
  }
  if (name.length > NAME_MAX) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
    let cut = NAME_MAX - ext.length;
    // a cut between the two halves of a pair: drop the pair, not its half
    if (/[\uD800-\uDBFF]/.test(name.charAt(cut - 1)) && /[\uDC00-\uDFFF]/.test(name.charAt(cut))) cut -= 1;
    name = name.slice(0, cut).trimEnd() + ext;
  }
  return name;
}

/** The phone's file name limit in UTF-8 bytes: a name past it is refused by the system's own picker. */
const PICKER_MAX_BYTES = 255;

/** A cleaned name within {@link PICKER_MAX_BYTES} bytes for the picker: cut at whole characters, the extension kept. */
function pickerName(name: string): string {
  const total = pieceBytes(name);
  if (total === null || total <= PICKER_MAX_BYTES) return name;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
  const stem = name.slice(0, name.length - ext.length);
  let room = PICKER_MAX_BYTES - (pieceBytes(ext) ?? ext.length);
  let kept = "";
  for (const ch of stem) {
    const bytes = pieceBytes(ch);
    if (bytes === null || bytes > room) break;
    kept += ch;
    room -= bytes;
  }
  return kept.trimEnd() + ext;
}

/** The type the picker is told: a well-formed media type, or plain bytes. A hint for the picker, never a decision. */
export function cleanMime(raw: string | undefined): string {
  const type = (raw ?? "").split(";")[0]!.trim().toLowerCase();
  return /^[a-z]+\/[a-z0-9][a-z0-9.+-]{0,126}$/.test(type) ? type : "application/octet-stream";
}

export async function saveAttachment(
  ask: Requests["file.save"]["ask"], signal: AbortSignal, deps: FileSaveDeps,
): Promise<{ saved: FileSaved }> {
  if (!isAttachmentId(ask.attachmentId)) return { saved: "failed" };
  const got = await deps.http.file(ask.scope, ask.attachmentId, signal);
  if ("refused" in got || got.status !== 200 || signal.aborted) return { saved: "failed" };
  const { bytes } = got;
  const type = got.type ?? undefined;
  let cached: string;
  try {
    cached = await deps.cache(bytes);
  } catch {
    return { saved: "failed" };
  }
  try {
    if (signal.aborted) return { saved: "failed" };
    return { saved: await deps.pick(cached, pickerName(cleanFileName(ask.filename)), cleanMime(type)) };
  } catch {
    return { saved: "failed" };
  } finally {
    await deps.remove(cached).catch(() => {});
  }
}
