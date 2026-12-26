/**
 * LOOKING AT A LETTER'S FILE FROM THE SHELL. The page names the part by its id and nothing else of the page's is
 * trusted. Native fetches `GET /attachments/:id` through the HTTP door itself, its bytes exactly as the server sent
 * them (`HttpDoor.file`), so they never pass through the page and the page frames no PDF. Only a type on the list is
 * opened, by the type the server says the part is: a PDF, a picture the system draws, plain text. The bytes are
 * written under the sender's name made plain, in a fresh random folder of the app's cache, opened in the system's
 * own viewer (Android's through a one-use read grant, the iPhone's Quick Look), and the cached copy is removed once
 * the viewer is done, whatever it answered.
 *
 * Imports nothing native: the files and the viewer are handed in (`file-save-native.ts`), so the suite holds it.
 */
import type { FileShown, Requests } from "./bridge-kinds";
import { isAttachmentId } from "./bridge-kinds";
import { cleanFileName, cleanMime } from "./file-save";
import { pieceBytes } from "./framing";
import type { HttpDoor } from "./http-door";

/**
 * The types the system's viewer is asked to open, each with the extensions its cached copy may end in (the first is
 * added to a name that ends in none of them, so the viewer opens the file by the type the server said it is).
 */
export const SHOWN_TYPES: ReadonlyMap<string, readonly string[]> = new Map([
  ["application/pdf", [".pdf"]],
  ["image/jpeg", [".jpg", ".jpeg"]],
  ["image/png", [".png"]],
  ["image/gif", [".gif"]],
  ["image/webp", [".webp"]],
  ["image/heic", [".heic"]],
  ["image/heif", [".heif"]],
  ["text/plain", [".txt"]],
]);

/** The most bytes a cached file's name may hold: the phone's file name limit, so a long sender's name fits. */
const NAME_MAX_BYTES = 255;

/** The sender's name for the file, made plain (`cleanFileName`), ending in one of its type's extensions, cut to
 * `NAME_MAX_BYTES` UTF-8 bytes: the stem keeps whole characters and the extension always stays. */
function shownName(raw: string | null, exts: readonly string[]): string {
  const name = cleanFileName(raw ?? "attachment");
  const lower = name.toLowerCase();
  const cut = exts.find((ext) => lower.endsWith(ext));
  const stem = cut === undefined ? name : name.slice(0, name.length - cut.length);
  const suffix = cut === undefined ? exts[0] : name.slice(stem.length);
  let room = NAME_MAX_BYTES - (pieceBytes(suffix) ?? suffix.length);
  let kept = "";
  for (const ch of stem) {
    const bytes = pieceBytes(ch);
    if (bytes === null || bytes > room) break;
    kept += ch;
    room -= bytes;
  }
  return `${kept}${suffix}`;
}

export interface FileShowDeps {
  /** The door's own file read: the part's bytes exactly as the server sent them. */
  readonly http: Pick<HttpDoor, "file">;
  /** Writes the bytes as `name` in a fresh random folder of the app's cache for shown files; answers where. */
  readonly cache: (bytes: Uint8Array, name: string) => Promise<string>;
  /** The system's own viewer, until it is done; `noViewer` where nothing on the phone opens the type. */
  readonly show: (cached: string, mime: string) => Promise<"shown" | "noViewer">;
  readonly remove: (cached: string) => Promise<void>;
}

export async function showAttachment(
  ask: Requests["file.show"]["ask"], signal: AbortSignal, deps: FileShowDeps,
): Promise<{ shown: FileShown }> {
  if (!isAttachmentId(ask.attachmentId)) return { shown: "failed" };
  const got = await deps.http.file(ask.scope, ask.attachmentId, signal);
  if ("refused" in got || got.status !== 200 || signal.aborted) return { shown: "failed" };
  const mime = cleanMime(got.type ?? undefined);
  const exts = SHOWN_TYPES.get(mime);
  if (exts === undefined) return { shown: "refused" };
  let cached: string;
  try {
    cached = await deps.cache(got.bytes, shownName(got.name, exts));
  } catch {
    return { shown: "failed" };
  }
  try {
    if (signal.aborted) return { shown: "failed" };
    return { shown: (await deps.show(cached, mime)) === "shown" ? "shown" : "failed" };
  } catch {
    return { shown: "failed" };
  } finally {
    await deps.remove(cached).catch(() => {});
  }
}
