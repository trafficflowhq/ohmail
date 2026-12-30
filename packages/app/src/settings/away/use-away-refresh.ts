import { useSettingsStamp } from "@ohmail/app-logic/consent";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import { useEffect, type RefObject } from "react";
import { useFrameElement } from "../../frame/FrameRoot.js";
import { useFrame } from "../../frame/index.js";
import type { AwayState } from "./model.js";

/** Re-read the visible pane when it is looked at again. The returned read says whether it asked: a hidden page does not. */
export function useAwayRefresh(on: boolean, held: RefObject<AwayState>, ask: () => void): () => boolean {
  const { engine } = useFrame().host;
  const frame = useFrameElement();
  const stamp = useSettingsStamp();
  const refresh = useStableCallback((): boolean => {
    const { saved, pending } = held.current;
    if (!on || !saved || pending || frame?.current?.ownerDocument.hidden) return false;
    ask();
    return true;
  });
  useEffect(() => {
    const doc = frame?.current?.ownerDocument;
    if (!on || !doc) return;
    doc.defaultView?.addEventListener("focus", refresh);
    doc.addEventListener("visibilitychange", refresh);
    return () => {
      doc.defaultView?.removeEventListener("focus", refresh);
      doc.removeEventListener("visibilitychange", refresh);
    };
  }, [on, refresh, frame]);
  useEffect(() => {
    // Both Away panes already watch the settings stamp. Null is a mirror with
    // no changes yet. Only hosts without that signal need the sync fallback.
    if (!on || stamp !== undefined || !("drainsCompleted" in engine)) return;
    let drains = engine.drainsCompleted();
    const sequence = () => engine.read().entries("settings")[0]?.seq;
    let settings = sequence();
    return engine.subscribe(() => {
      const next = engine.drainsCompleted();
      if (next === drains) return;
      drains = next;
      // An ordinary save already returned the current row. Empty polls must not
      // start another watcher after that receipt. Focus still revalidates it.
      const before = settings;
      settings = sequence();
      // A change that travels is asked after on its own.
      if (held.current.travels) return;
      if (held.current.outcome?.kind !== "saved" || settings !== before) refresh();
    });
  }, [engine, on, stamp, held, refresh]);
  return refresh;
}
