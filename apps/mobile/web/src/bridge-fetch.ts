/**
 * THE PAGE'S ONE TRANSPORT: the client engine's requests, as the bridge's `http` kind. The adapter's
 * base is empty, so every request it makes is a root-relative path; this refuses anything else before
 * it is posted. Native composes the server, the base and the bearer, and answers with what the page
 * may read. The page names no host, holds no credential and sends no cookie.
 */
import type { Body, HttpMethod } from "../../src/shell/bridge-kinds";
import { STAGED_UPLOAD_MS } from "../../src/shell/staged-uploads";
import { BridgeRefused, type Bridge } from "./bridge";
import { bytesOfBase64 } from "./engine-package";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const METHODS = new Set<string>(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const NO_BODY = new Set([101, 204, 205, 304]);
/** A request this large carries a letter's files, on its own path or in the letter itself. */
const FILES_FROM = 512 * 1024;
/** How long such a request may take: what native gives an upload, and the time for the answer to come back here. */
export const FILES_DEADLINE_MS = STAGED_UPLOAD_MS + 15_000;

function b64Of(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function bodyOf(body: RequestInit["body"]): Promise<Body | null> {
  if (body == null) return null;
  if (typeof body === "string") return { as: "text", text: body };
  if (body instanceof Uint8Array) return { as: "b64", b64: b64Of(body) };
  if (body instanceof ArrayBuffer) return { as: "b64", b64: b64Of(new Uint8Array(body)) };
  if (body instanceof Blob) return { as: "b64", b64: b64Of(new Uint8Array(await body.arrayBuffer())) };
  throw new TypeError("the shell's transport carries text and bytes only");
}

export function bridgeFetch(bridge: Bridge, scope: string): Fetch {
  return async (url, init = {}) => {
    if (typeof url !== "string" || !url.startsWith("/") || url.startsWith("//")) {
      throw new TypeError("the page names no host: a request is a root-relative path");
    }
    const method = (init.method ?? "GET").toUpperCase();
    if (!METHODS.has(method)) throw new TypeError(`the shell's transport does not carry ${method}`);
    const headers: [string, string][] = [];
    new Headers(init.headers).forEach((value, name) => headers.push([name.toLowerCase(), value]));
    const body = await bodyOf(init.body);
    const large = body !== null && (body.as === "text" ? body.text : body.b64).length > FILES_FROM;
    const answer = await bridge.request(
      "http",
      { scope, method: method as HttpMethod, path: url, headers, body },
      { ...(init.signal ? { signal: init.signal } : {}), ...(large ? { deadlineMs: FILES_DEADLINE_MS } : {}) },
    ).catch((error: unknown) => {
      // Match fetch's network failure while preserving cancellations and scope refusals.
      if (error instanceof BridgeRefused && error.refused === "unreachable") {
        throw new TypeError("The phone could not reach the server", { cause: error });
      }
      throw error;
    });
    const bytes = answer.body === null ? null
      : answer.body.as === "text" ? answer.body.text
      : bytesOfBase64(answer.body.b64);
    return new Response(NO_BODY.has(answer.status) ? null : bytes, { status: answer.status, headers: answer.headers as [string, string][] });
  };
}
