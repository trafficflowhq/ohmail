import { createContext, useContext, useLayoutEffect, useRef, type RefObject } from "react";
import { quickTerms, useQuickStore } from "@ohmail/app-logic/lists/quick-find";
import {
  releasesReaderPosition,
  scrollProgrammatically,
} from "@ohmail/app-logic/session/programmatic-scroll";
import { FrameContext } from "../frame/commands.js";
import { afterPaint } from "@ohmail/app-logic/lists/visit";
import { keepsPositionKey } from "../keys/modifier-keys.js";
import { fragmentOf } from "../frame/route.js";
import type { Route } from "../frame/contract.js";

/** A card stream owns its reading offset, including on the single-column phone. */
export const QuickCapture = createContext<RefObject<(() => void) | null> | null>(null);

type Position = {
  route: Route;
  scope: string | null;
  list: number;
  reading: number;
};

function panes(input: HTMLInputElement | null) {
  const root = input?.closest(".fr-main");
  return {
    list: root?.querySelector<HTMLElement>(".ob-scroll, .pl-scroll"),
    reading: root?.querySelector<HTMLElement>(".fr-reading .oh-sheet-scroll"),
  };
}

/** Keep the original position through edits and keyboard previews. Clearing never enters a letter. */
export function useQuickReturn(place: string, words: string, input: RefObject<HTMLInputElement | null>) {
  const { setQuickWords, typeQuickWords } = useQuickStore();
  const capture = useContext(QuickCapture);
  const inner = useContext(FrameContext);
  const frame = inner?.api;
  const route = frame?.route;
  const scope = frame?.host?.session.scope ?? null;
  const saved = useRef<Position | null>(null);
  useLayoutEffect(() => {
    const before = saved.current;
    if (!before || !route || quickTerms(words).length) return;
    if (scope !== before.scope || route.place !== before.route.place || route.sub !== before.route.sub) {
      saved.current = null;
      return;
    }
    if (route.open !== before.route.open) return;
    saved.current = null;
    const moved = new Set<HTMLElement>();
    const restore = () => {
      const { list, reading } = panes(input.current);
      if (list && !moved.has(list)) scrollProgrammatically(list, before.list);
      if (reading && !capture && !moved.has(reading)) scrollProgrammatically(reading, before.reading);
    };
    restore();
    // A releasing gesture on a pane is the reader's own scroll: the deferred write skips that pane.
    const stops: Array<() => void> = [];
    const onGesture = (pane: HTMLElement) => (event: Event) => {
      if (!releasesReaderPosition(event)) return;
      if (event.type === "keydown" && keepsPositionKey(event as KeyboardEvent)) return;
      moved.add(pane);
    };
    const gestures = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    const seen = panes(input.current);
    for (const pane of [seen.list, seen.reading]) {
      if (!pane) continue;
      const mark = onGesture(pane);
      for (const event of gestures) {
        pane.addEventListener(event, mark, { capture: true, passive: true });
        stops.push(() => pane.removeEventListener(event, mark, true));
      }
    }
    const stopAll = () => {
      for (const stop of stops) stop();
    };
    // A restored selection can bring its row into view after the virtual window measures it.
    const cancelPaint = afterPaint(input.current, () => {
      stopAll();
      restore();
    });
    return () => {
      stopAll();
      cancelPaint();
    };
  }, [scope, words, input, route, capture]);
  return (next: string) => {
    if (quickTerms(next).length) {
      if (!saved.current && route) {
        const { list, reading } = panes(input.current);
        capture?.current?.();
        saved.current = { route, scope, list: list?.scrollTop ?? 0, reading: reading?.scrollTop ?? 0 };
      }
      typeQuickWords(place, next);
      return;
    }
    const before = saved.current;
    if (
      before &&
      inner &&
      frame &&
      before.scope === scope &&
      before.route.place === route?.place &&
      before.route.sub === route.sub
    ) {
      const moved = before.route.open !== route.open || before.route.wholeThread !== route.wholeThread;
      if (!capture && before.route.open && (moved || !panes(input.current).reading) && inner.readerPosition) {
        inner.readerPosition.current = {
          address: fragmentOf(before.route),
          top: before.reading,
          square: null,
          filterScope: scope,
        };
      }
      if (moved) frame.commands.open(before.route.open, "replace", before.route.wholeThread);
    }
    setQuickWords(place, next);
  };
}
