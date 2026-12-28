"use client";

/**
 * WHEN A PERSON LEAVES THE OHBOX, its visit mark moves (`OhmailEngine.markOhboxVisit`), and the
 * where-line counts from there next time. A visit is the Ohbox open with the tab visible; it ends on
 * a switch to another pile, the tab going hidden, or the page unloading. Opening a message, in the
 * split pane or the reader sheet, keeps the Ohbox open and is not a leave. A visit nobody saw writes
 * nothing, and neither does the demo (`open` is false there). The mark is device-local and never on
 * the wire.
 */
import { useEffect, useRef } from "react";
import { documentHidden } from "../session/document-hidden.js";
import { watchClockRestore } from "../session/day-clock.js";
import { afterPaint } from "../lists/visit.js";

export interface VisitMarker {
  markOhboxVisit(): Promise<boolean>;
}

/**
 * A switched leave writes once its frame has painted — but a page that hides before that frame has
 * no next paint to wait for; the frame would fire on a later resume, marking long after the
 * departure. So the wait also ends at pagehide or the tab going hidden, whichever comes first.
 */
function afterSwitchPaint(body: HTMLElement, write: () => void): void {
  if (documentHidden()) {
    write();
    return;
  }
  let done = false;
  let cancel: () => void = () => {};
  function onHide(): void {
    finish();
  }
  function onHidden(): void {
    if (documentHidden()) finish();
  }
  const finish = (): void => {
    if (done) return;
    done = true;
    body.ownerDocument.removeEventListener("visibilitychange", onHidden);
    body.ownerDocument.defaultView?.removeEventListener("pagehide", onHide);
    cancel();
    write();
  };
  body.ownerDocument.addEventListener("visibilitychange", onHidden);
  body.ownerDocument.defaultView?.addEventListener("pagehide", onHide);
  cancel = afterPaint(body, finish);
}

export function useOhboxVisitMark(engine: VisitMarker | null | undefined, open: boolean): void {
  /** Was the Ohbox visible at some point since the last leave? Only then is a leave written. */
  const seen = useRef(false);
  const engineRef = useRef(engine);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (engineRef.current !== engine) seen.current = open && !documentHidden();
    engineRef.current = engine;
  }, [engine, open]);

  useEffect(() => {
    const leave = (switched = false): void => {
      if (!seen.current) return;
      seen.current = false;
      const marker = engineRef.current;
      const write = (): void => {
        void marker?.markOhboxVisit().catch(() => { /* the next leave tries again */ });
      };
      /* A switch writes once its frame has painted, or at once if the page hides first: the write
         moves the mirror's version, and every pile re-derived before the next pile could paint. */
      if (switched) afterSwitchPaint(document.body, write);
      else write();
    };
    // A switch away from the Ohbox. Not on unmount: a sign-out takes the mirror with it.
    if (wasOpen.current && !open) leave(true);
    wasOpen.current = open;
    if (!open) return;
    if (!documentHidden()) seen.current = true;
    const onPageHide = (): void => leave();
    const onVisibility = (): void => {
      if (documentHidden()) leave();
      else seen.current = true;
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    const stopRestore = watchClockRestore(() => { if (!documentHidden()) seen.current = true; });
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      stopRestore();
    };
  }, [open]);
}
