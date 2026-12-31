/**
 * THE GLASS: what a phone's host says about its window's edges, written where the frame's sheets read it, and the
 * system's back. The app's room is the whole glass: nothing is kept free at its foot. What scrolls runs to the edge;
 * what is fixed keeps the larger of its own margin and the inset the system reports (`foot.css`), never the two
 * added; under a keyboard the inset counts 0, and `--kb` is what the keys still cover (`keyboard-room.ts`). A host
 * that answers none of these keys gets nothing written.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { foldLineOf, type FoldLine } from "@ohmail/app-logic/touch";
import { closeLayers, closeTopOverlay, openLayers, watchLayers } from "@ohmail/ui/base";
import { NONE } from "../host/contract.js";
import type { Signal } from "../host/signals.js";
import { useFrame, useRailOpen } from "./commands.js";
import { useSignal } from "./feeds.js";
import { watchKeyboardRoom } from "./keyboard-room.js";
import "./foot.css";

const SILENT: Signal<null> = { read: () => null, subscribe: () => () => undefined };

const px = (n: number) => `${n}px`;

/** One mark on the root, a length or a word; `null`: none. */
const marked = (root: HTMLElement, name: string): string | null =>
  name.startsWith("--") ? root.style.getPropertyValue(name) || null : root.getAttribute(name);

function mark(root: HTMLElement, name: string, value: string | null): void {
  if (name.startsWith("--")) {
    if (value) root.style.setProperty(name, value);
    else root.style.removeProperty(name);
  } else if (value === null) root.removeAttribute(name);
  else root.setAttribute(name, value);
}

/** Every mark the glass writes now, by name; a mark left out is not written. */
function marksOf(
  insets: { bottom: number; left: number; right: number } | null,
  keyboard: number | null,
  fold: FoldLine | null,
): Record<string, string> {
  const marks: Record<string, string> = {};
  if (insets !== null || keyboard !== null) marks["data-foot"] = "glass";
  if (insets !== null) {
    /* What stands on the keys keeps nothing more. */
    marks["--sys-b"] = px(keyboard ? 0 : insets.bottom);
    marks["--sys-l"] = px(insets.left);
    marks["--sys-r"] = px(insets.right);
  }
  if (fold !== null) {
    marks["data-fold"] = fold.orientation === "vertical" ? "book" : "table";
    marks["--fold-at"] = px(fold.at);
    marks["--fold-band"] = px(fold.band);
    marks["--fold-floor"] = px(fold.floor);
  }
  return marks;
}

export function useGlass(drawn: RefObject<HTMLElement | null>): void {
  const { host, route, plan, commands } = useFrame();
  const [railOpen] = useRailOpen();
  const { insets, keyboard, posture, back } = host.signals;
  const facts = useSignal(host.device.window);
  const edges = useSignal(insets === NONE ? SILENT : insets);
  const keys = useSignal(keyboard === NONE ? SILENT : keyboard);
  const folds = useSignal(posture === NONE ? SILENT : posture);
  const fold = folds === null ? null : foldLineOf(facts, folds.folds);
  const marks = marksOf(edges, keys === null ? null : keys.height, fold);
  const key = JSON.stringify(marks);

  /* What stood at each name before the glass wrote it: only that is put back. */
  const before = useRef(new Map<string, string | null>());
  useLayoutEffect(() => {
    const root = drawn.current?.ownerDocument.documentElement;
    if (!root) return;
    const written = JSON.parse(key) as Record<string, string>;
    /* A mark that stays is never taken off in between: the page would be laid out without it. */
    for (const [name, value] of before.current) {
      if (name in written) continue;
      mark(root, name, value);
      before.current.delete(name);
    }
    for (const [name, value] of Object.entries(written)) {
      const stands = marked(root, name);
      if (!before.current.has(name)) before.current.set(name, stands);
      if (stands !== value) mark(root, name, value);
    }
  }, [drawn, key]);
  useLayoutEffect(() => {
    const root = drawn.current?.ownerDocument.documentElement;
    const stood = before.current;
    return () => {
      if (root) for (const [name, value] of stood) mark(root, name, value);
      stood.clear();
    };
  }, [drawn]);

  useLayoutEffect(() => {
    const root = drawn.current?.ownerDocument.documentElement;
    if (root && (facts.pointer === "coarse" || keyboard !== NONE))
      return watchKeyboardRoom(root, keyboard === NONE ? SILENT : keyboard);
  }, [drawn, facts.pointer, keyboard]);

  /*
   * Back closes what lies over the page first, the newest before the rest (the one list of open layers), then the
   * rail, then an open sender or letter, and only then leaves the place. Where the shell has no back of its own,
   * the browser's is the address, and it keeps the same list.
   */
  const byTouch = plan.device === "phone" || facts.pointer === "coarse";
  const { address } = host.device;
  useEffect(() => {
    if (back !== NONE || !byTouch) return;
    return address.layers?.({ open: openLayers, close: closeLayers, watch: watchLayers });
  }, [back, byTouch, address]);
  const now = useRef({ railOpen, route, plan });
  now.current = { railOpen, route, plan };
  useEffect(() => {
    if (back === NONE) return;
    return back.subscribe(() => {
      if (closeTopOverlay()) return true;
      const { railOpen, route } = now.current;
      if (railOpen) {
        commands.rail(false);
        return true;
      }
      if (route.place === "screener" && route.words.sender === "open") {
        commands.go({ place: "screener", sub: route.sub }, { history: "dismiss-preview", replace: true });
        return true;
      }
      if (route.open !== null) {
        commands.open(null);
        return true;
      }
      const { columns, device } = now.current.plan;
      if (columns === 1 && route.stage === null) {
        switch (route.place) {
          case "search":
            commands.closeSearch();
            return true;
          case "address":
            commands.closeAddress();
            return true;
          case "calsearch":
          case "frommail":
            // Back on a calendar search or its from-mail list leaves for the calendar, as tapping the product does.
            // The agenda panel cannot stand on a phone, so its word counts as absent there.
            if (route.words.panel === undefined || (route.words.panel === "agenda" && device === "phone")) {
              commands.switchProduct("cal");
              return true;
            }
            break;
        }
      }
      const section =
        columns === 1 &&
        route.stage === null &&
        route.sub !== null &&
        route.sub !== "" &&
        (route.place === "settings" || route.place === "calsettings");
      if (section) {
        commands.go({ place: route.place, sub: null });
        return true;
      }
      return false;
    });
  }, [back, commands]);
}
