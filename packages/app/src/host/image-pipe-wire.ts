/**
 * REMOTE PICTURES ON A DOOR WITH NO ORIGIN: a window whose engine is reached over a pipe or a bridge, and not a port
 * (the desktop's command channel, the phone page's bridge), so no `<img src>` can name the proxy the way the hosted
 * client does. The bytes take the road mail bodies already take and reach the frame as a `data:` URI, which
 * `frameCsp` has always admitted and does not move for. The fetch is the door's `GET /img`, the same
 * `PrivacyService.proxyImage` the hosted door runs; this module is transport and adds no policy of its own.
 */
import type { ImageOriginWire, ImagePipeWire } from "./wires.js";

type Request = (path: string, init?: RequestInit) => Promise<Response>;

/** What `GET /img` is willing to have been. Anything else is a refusal, not a picture. */
const IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/apng",
]);

/**
 * Bytes → a `data:` URI, in chunks.
 *
 * `String.fromCharCode(...bytes)` on a whole image overflows the call stack somewhere around a
 * hundred thousand arguments — a picture-sized input, not an exotic one — so the call takes bounded
 * slices, handed as an argument list through `Reflect.apply`; a spread would walk the iterator.
 * `btoa` is the platform's, and the window is a browser.
 */
function dataUri(type: string, bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x2000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += Reflect.apply(String.fromCharCode, undefined, bytes.subarray(i, i + CHUNK));
  }
  return `data:${type};base64,${btoa(binary)}`;
}

/**
 * Fetch one remote picture for one message through this window's engine.
 *
 * Resolves to a `data:` URI, or `null` for every refusal — SSRF gate, opted-out account, beacon,
 * non-image type, transport failure. ONE return value for all of them: the caller's only move is
 * the blanked box, and a thrown error would have to be classified by a renderer that cannot act
 * on the difference. The door logs which arm refused.
 *
 * `mid` is the AUTHORISATION: the proxy refuses a message this account does not own.
 */
async function pictureVia(fetchImpl: Request, messageId: string, url: string): Promise<string | null> {
  try {
    const path = `/img?mid=${encodeURIComponent(messageId)}&u=${encodeURIComponent(url)}`;
    const res = await fetchImpl(path);
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    /* The type is the door's answer, checked here too rather than trusted: a proxy that ever
       served something else must not be able to put it in the frame as a picture. */
    if (!IMAGE_TYPES.has(type)) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length === 0) return null;
    return dataUri(type, bytes);
  } catch {
    return null;
  }
}

/**
 * Store a Show images press for one message through this window's engine, the door's own
 * `POST /messages/:id/load-remote`; `/img` serves that message's pictures from then on. Rejects
 * with the engine's own sentence, or the status line when it composed none.
 */
async function loadRemoteVia(fetchImpl: Request, messageId: string): Promise<void> {
  const res = await fetchImpl(`/messages/${encodeURIComponent(messageId)}/load-remote`, { method: "POST" });
  if (res.ok) return;
  let said: string | undefined;
  try {
    said = ((await res.json()) as { error?: { message?: string } }).error?.message;
  } catch {
    /* Not JSON, or an empty body. The status is all there is. */
  }
  throw new Error(said ?? `the mail engine answered ${res.status}`);
}

/**
 * Both halves over one transport. Each names the engine's own `GET /img` and `POST /messages/:id/load-remote`; the
 * door behind them holds the gate.
 */
export function imagePipeVia(fetchImpl: Request): ImagePipeWire {
  return {
    fetch: (messageId, url) => pictureVia(fetchImpl, messageId, url),
    record: (messageId) => loadRemoteVia(fetchImpl, messageId),
  };
}

/**
 * A letter's pictures for a window no picture has an address in: the desktop window over its pipe, the phone's page
 * over its bridge. The letter's queue asks for them a few at a time, as in a browser. What stands in the letter's
 * document meanwhile is a name in a scheme nothing can fetch.
 */
export function pictureWireVia(fetchImpl: Request): ImageOriginWire {
  const pipe = imagePipeVia(fetchImpl);
  return {
    address: (messageId, url) => `picture:#${new URLSearchParams({ mid: messageId, u: url }).toString()}`,
    load: pipe.fetch,
    record: pipe.record,
  };
}
