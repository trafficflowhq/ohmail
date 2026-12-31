"use client";

/**
 * THE DEMO'S INVENTED MAIL IS HANDED IN, never imported here. The shell stands under every signed-in mailbox, and a
 * static import put the whole sample mailbox, with a PDF of a megabyte made while it loads, into the first file of each
 * of them. Only the demo's own page names it (`demo/host.ts`) and gives it here while it loads (`demo/DemoShell.tsx`).
 */
import type { EngineAdapter } from "@ohmail/client-engine";
import { useEffect, useState } from "react";

let make: (() => EngineAdapter) | null = null;

/** Called once, by the demo's page while it loads. */
export function giveDemoWorld(adapter: () => EngineAdapter): void {
  make = adapter;
}

/** The demo's adapter. Asked for without the demo's page, it refuses: nothing else may stand in for the invented mail. */
export function demoAdapter(): EngineAdapter {
  if (make === null) throw new Error("ohmail: the demo was asked for before its page was loaded.");
  return make();
}

/**
 * Whether the demo can be built now. It always can on the demo's own page. A tab opened for a mailbox whose address
 * turns into the demo's loads that page first (`load`); until it is here, nothing of the mailbox runs (`engine.tsx`).
 */
export function useDemoWorld(wanted: boolean, load: (() => Promise<unknown>) | undefined): boolean {
  const [here, setHere] = useState(() => make !== null);
  useEffect(() => {
    if (!wanted || here || load === undefined) return;
    let left = false;
    load().then(
      () => {
        if (!left) setHere(make !== null);
      },
      // Thrown while drawing, so the page says it could not open instead of waiting for ever.
      (cause: unknown) => {
        if (!left)
          setHere(() => {
            throw cause;
          });
      },
    );
    return () => {
      left = true;
    };
  }, [wanted, here, load]);
  return here;
}
