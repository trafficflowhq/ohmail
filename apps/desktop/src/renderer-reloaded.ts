/**
 * THE SHELL RELOADED THIS WINDOW BECAUSE ITS WEB PROCESS DIED, and marked the address to say so
 * (`src-tauri/src/renderer_recovery.rs`, `RELOADED_MARK`). The mark is taken once, before the
 * first render, and the address is put back without it so a later reload says nothing.
 */
import { useEffect } from "react";
import { useWindowReport } from "@ohmail/app/frame";

import { DOOR_COPY } from "./door-copy.js";

export const RELOADED_PARAM = "renderer";
export const RELOADED_VALUE = "reloaded";

interface Place {
  search: string;
  pathname: string;
  hash: string;
}
interface Entries {
  state: unknown;
  replaceState(data: unknown, unused: string, url?: string): void;
}

/** True once when the address carries the mark; the mark is removed, the view (hash) kept. */
export function takeReloadedMark(place: Place = location, entries: Entries = history): boolean {
  const params = new URLSearchParams(place.search);
  if (params.get(RELOADED_PARAM) !== RELOADED_VALUE) return false;
  params.delete(RELOADED_PARAM);
  const rest = params.toString();
  try {
    entries.replaceState(entries.state, "", `${place.pathname}${rest ? `?${rest}` : ""}${place.hash}`);
  } catch {
    /* A refused cleanup may leave the mark for a later reload, but it must not interrupt startup. */
  }
  return true;
}

/**
 * How long the sentence stands: the window comes back with it, so it stays through the start and long enough to be
 * read after it. It asks for no press: nothing is left for the person to do.
 */
export const RELOADED_SAID_FOR_MS = 12_000;

/** The one sentence, passing by itself. Inside the window report (a polite live region, named by its sentence) and the language provider. */
export function RendererReloaded({ reloaded }: { reloaded: boolean }): null {
  const report = useWindowReport();
  useEffect(() => {
    if (reloaded) report?.(DOOR_COPY.rendererReloaded, { duration: RELOADED_SAID_FOR_MS });
  }, [reloaded, report]);
  return null;
}

