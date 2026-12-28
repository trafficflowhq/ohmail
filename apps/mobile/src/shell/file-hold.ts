/**
 * A LETTER'S FILE, HELD NATIVELY FOR THE PAGE, ONCE FOR EVERYTHING DONE WITH IT. The page names the part and gets a name
 * for the hold, the file's size and, for a photo, a small picture of it: never the file. Looking at it (`file-show.ts`)
 * and saving it (`file-save.ts`) take the bytes from here, so a file is fetched once, through the HTTP door itself (the
 * live scope, the account binding, the route list and the body bound all hold). What the page draws itself, a picture in
 * the text, an invitation's words, the look at a file that goes with a forward, is read out of the hold.
 *
 * WHICH FILES STAND HERE IS THE PAGE'S: it asks, orders, asks again and lets go. This side gives a held file out only
 * while the door itself would still answer that page (`HttpDoor.stands`, the account binding included), asks that at
 * every use, and forgets everything once it would not and with the page. Imports nothing native.
 */
import type { FileFault, Refused, Requests } from "./bridge-kinds";
import { isAttachmentId } from "./bridge-kinds";
import { cleanMime } from "./file-save";
import type { HttpDoor } from "./http-door";

type Got = Exclude<Awaited<ReturnType<HttpDoor["file"]>>, { readonly refused: string }>;

/** Behind the page's own bound (32 MB, eight files), for a page that lost track. */
const HELD_BYTES_MAX = 64 * 1024 * 1024;
const SMALL_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
/** Past this a photo is not decoded unasked: it takes four bytes a pixel. */
const PIXELS_MAX = 16_000_000;
/** The most a small picture may weigh on its way to the page. */
const SMALL_MAX = 64 * 1024;

export interface FileHoldDeps {
  readonly http: Pick<HttpDoor, "file" | "stands">;
  /** A photo drawn small, as a JPEG's base64; left out where this build cannot. */
  readonly small?: (bytes: Uint8Array) => Promise<string | null>;
}

const base64Of = (bytes: Uint8Array): string => {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

/** What the server said of a file it did not give, by its own envelope; nothing else of it is read. */
function faultOf({ status, bytes, retryAfter }: Got): FileFault {
  // An answer that is no refusal and not the whole file: it broke on the way.
  if (status < 400) return { status, code: "network", retryable: true };
  let error: { code?: unknown; retryable?: unknown } | undefined;
  try {
    error = (JSON.parse(new TextDecoder().decode(bytes)) as { error?: typeof error }).error;
  } catch { /* no envelope: the status says it */ }
  return {
    status,
    code: typeof error?.code === "string" ? error.code.slice(0, 64) : null,
    retryable: typeof error?.retryable === "boolean" ? error.retryable : status >= 500 || status === 429,
    ...(retryAfter === undefined ? {} : { retryAfter }),
  };
}

export class FileHold {
  private readonly held = new Map<string, { readonly id: string; readonly file: Got }>();
  private made = 0;

  constructor(private readonly deps: FileHoldDeps) {}

  async prepare(ask: Requests["file.prepare"]["ask"], signal: AbortSignal): Promise<Requests["file.prepare"]["answer"] | { readonly refused: Refused }> {
    if (!isAttachmentId(ask.attachmentId)) return { fault: { status: 400, code: "malformed", retryable: false } };
    const file = await this.deps.http.file(ask.scope, ask.attachmentId, signal);
    if ("refused" in file) {
      return file.refused === "tooLarge"
        ? { fault: { status: 413, code: "payload_too_large", retryable: false } }
        : { refused: file.refused as Refused };
    }
    if (file.status !== 200) return { fault: faultOf(file) };
    const small = await this.smallOf(file).catch(() => null);
    // Asked for while the page or its account changed: nothing is held for nobody.
    if (!await this.standing(ask.scope) || signal.aborted) return { refused: "foreignScope" };
    const hold = `f${++this.made}`;
    this.held.set(hold, { id: ask.attachmentId, file });
    this.keepWithin(hold);
    return { hold, size: file.bytes.byteLength, ...(small === null ? {} : { small }) };
  }

  /** The held file, else the door's own: a look and a save go on where the page's hold is gone. */
  async file(scope: string, attachmentId: string, signal: AbortSignal): ReturnType<HttpDoor["file"]> {
    if (!await this.standing(scope)) return { refused: "foreignScope" };
    const own = [...this.held.values()].reverse().find((held) => held.id === attachmentId);
    return own ? own.file : this.deps.http.file(scope, attachmentId, signal);
  }

  async read(ask: Requests["file.read"]["ask"]): Promise<Requests["file.read"]["answer"] | { readonly refused: Refused }> {
    const file = await this.standing(ask.scope) ? this.held.get(ask.hold)?.file : undefined;
    if (!file) return { refused: "foreignScope" };
    return { b64: base64Of(file.bytes) };
  }

  release(ask: Requests["file.release"]["ask"]): Record<never, never> {
    this.held.delete(ask.hold);
    return {};
  }

  clear(): void {
    this.held.clear();
  }

  /** Asked for a page the door would not answer any more: nothing is held any more. */
  private async standing(scope: string): Promise<boolean> {
    if (await this.deps.http.stands(scope)) return true;
    this.clear();
    return false;
  }

  private keepWithin(newest: string): void {
    let bytes = [...this.held.values()].reduce((sum, { file }) => sum + file.bytes.byteLength, 0);
    for (const [hold, { file }] of this.held) {
      if (bytes <= HELD_BYTES_MAX) return;
      if (hold === newest) continue;
      this.held.delete(hold);
      bytes -= file.bytes.byteLength;
    }
  }

  private async smallOf(file: Got): Promise<string | null> {
    const type = cleanMime(file.type ?? undefined);
    if (!this.deps.small || !SMALL_TYPES.has(type)) return null;
    const size = pictureSize(file.bytes);
    if (size === null || size.width * size.height > PIXELS_MAX) return null;
    const b64 = await this.deps.small(file.bytes);
    return b64 !== null && b64.length > 0 && b64.length <= SMALL_MAX ? `data:image/jpeg;base64,${b64}` : null;
  }
}

/** How many pixels a picture says it has, read off its first bytes before anything decodes it; null: not one of the four. */
export function pictureSize(b: Uint8Array): { readonly width: number; readonly height: number } | null {
  const u8 = (i: number): number => b[i] ?? 0;
  const be16 = (i: number): number => (u8(i) << 8) | u8(i + 1);
  const le16 = (i: number): number => u8(i) | (u8(i + 1) << 8);
  const le24 = (i: number): number => le16(i) | (u8(i + 2) << 16);
  const text = (i: number, n: number): string => String.fromCharCode(...b.subarray(i, i + n));
  const sized = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);
  if (text(1, 3) === "PNG") return sized(be16(16) * 0x10000 + be16(18), be16(20) * 0x10000 + be16(22));
  if (text(0, 4) === "GIF8") return sized(le16(6), le16(8));
  if (text(0, 4) === "RIFF" && text(8, 4) === "WEBP") {
    const kind = text(12, 4);
    if (kind === "VP8X") return sized(le24(24) + 1, le24(27) + 1);
    if (kind === "VP8 ") return sized(le16(26) & 0x3fff, le16(28) & 0x3fff);
    if (kind === "VP8L") return sized((le16(21) & 0x3fff) + 1, ((le24(22) >> 6) & 0x3fff) + 1);
    return null;
  }
  if (be16(0) !== 0xffd8) return null;
  for (let i = 2; i + 9 < b.length && u8(i) === 0xff; ) {
    const marker = u8(i + 1);
    // Fill bytes may stand before any marker; a decoder skips them.
    if (marker === 0xff) i += 1;
    // A frame header: every marker of that row of sixteen but the tables among them.
    else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
      return sized(be16(i + 7), be16(i + 5));
    else i += 2 + be16(i + 2);
  }
  return null;
}
