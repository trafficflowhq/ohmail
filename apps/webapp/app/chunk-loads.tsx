"use client";

import { useEffect, type ReactNode } from "react";
import { mountShellCache } from "./shell-cache";
import { ChunkLoadContext } from "@ohmail/app/frame";

export const page = { reload: (): void => { window.location.reload(); } };
const remedy = { replaced: buildReplaced, reload: () => page.reload() };

const pairedRemedy = { ...remedy, replaced: (cause: unknown) => buildReplaced(cause, true) };

export function BrowserChunkLoads({ children, web = false, paired = false }: {
  children: ReactNode; web?: boolean; paired?: boolean;
}) {
  useEffect(() => web ? mountShellCache() : undefined, [web]);
  return <ChunkLoadContext.Provider value={paired ? pairedRemedy : remedy}>{children}</ChunkLoadContext.Provider>;
}


/**
 * AFTER A SERVER UPGRADE an open tab asks for its own build's chunks, and the new server answers 404:
 * the network is fine and Try again fetches the same missing file. A chunk is judged gone only when
 * the server says so (404/410 to a fresh HEAD); a probe that cannot reach it is the connection.
 */
export async function buildReplaced(cause: unknown, paired = false): Promise<boolean> {
  const url = chunkUrl(cause, paired);
  if (url == null) return false;
  try {
    const res = await fetch(url, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(5_000) });
    return res.status === 404 || res.status === 410;
  } catch {
    return false;
  }
}

/** The chunk a failed import names: webpack's `request`, or the URL in a browser's import error (or its cause's). */
function chunkUrl(cause: unknown, paired: boolean, depth = 0): string | null {
  const c = cause as { request?: unknown; message?: unknown; cause?: unknown } | null | undefined;
  const raw = typeof c?.request === "string" ? c.request
    : typeof c?.message === "string" ? /(?:https?:\/\/|\/_next\/|\/assets\/)\S+/.exec(c.message)?.[0].replace(/\)$/, "") : undefined;
  // Some browsers omit the failed URL. A missing hashed entry also proves replacement.
  if (paired && c?.message === "Importing a module script failed.") {
    const entry = document.querySelector<HTMLScriptElement>('script[type="module"][src]');
    if (entry) return ownOrigin(entry.src, true);
  }
  return (raw ? ownOrigin(raw, paired) : null) ?? (c?.cause != null && depth < 3 ? chunkUrl(c.cause, paired, depth + 1) : null);
}

/** Where Next serves the build's chunks; next.config sets no basePath or assetPrefix. */
const CHUNK_PREFIX = "/_next/static/";

/** Only this app's own build chunks are asked about: never an /api path or any other URL an error names. */
function ownOrigin(raw: string, paired: boolean): string | null {
  if (typeof location === "undefined") return null;
  try {
    const url = new URL(raw, location.href);
    if (url.origin !== location.origin) return null;
    if (!paired) return url.pathname.startsWith(CHUNK_PREFIX) ? url.href : null;
    // Only hashed build files served by the paired desktop.
    return !url.search && /^\/assets\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\.(?:js|css)$/.test(url.pathname) ? url.href : null;
  } catch {
    return null;
  }
}
