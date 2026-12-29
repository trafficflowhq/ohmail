import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import "../../base/Overlays/menu.css";
import { between, EDGE } from "../../base/Overlays/menu-place.js";
import { portalRenderer } from "../../base/Overlays/portal-renderer.js";
import { consumeFirstPress } from "../../base/Overlays/composing-key.js";
import { cssRect, cssViewport } from "../../base/ui-zoom.js";

const HOLD_MS = 380;
const STAY_MS = 1100;
const DISMISS_KEY = "Escape";
const GAP = 6;

export function useSquareTip() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The square a touch holds open: its own leaving does not close it, any other square closes as ever. */
  const held = useRef<HTMLElement | null>(null);
  const clear = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  /** Clear only when this square still holds the anchor; focus may have moved the preview on. */
  const release = (element: HTMLElement) => setAnchor((now) => (now === element ? null : now));
  useEffect(() => clear, []);
  const cancel = (event?: PointerEvent<HTMLElement>) => {
    if (event && !event.isPrimary) return;
    clear();
    held.current = null;
    setAnchor(null);
  };
  return {
    anchor,
    /** A plain Escape takes the preview down — the visible preview belongs to the run, not to one square; the letter and the focus stay. True: the key was its. */
    escape: (event: KeyboardEvent<HTMLElement>): boolean => {
      if (event.key !== DISMISS_KEY || event.shiftKey || held.current) return false;
      event.stopPropagation();
      if (consumeFirstPress(event)) cancel();
      return true;
    },
    enter: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType === "mouse" && !held.current) setAnchor(event.currentTarget);
    },
    leave: ({ currentTarget }: { currentTarget: HTMLElement }) => {
      if (held.current !== currentTarget) release(currentTarget);
    },
    showForFocus: (element: HTMLElement) => {
      if (element.matches(":focus-visible")) setAnchor(element);
    },
    down: (event: PointerEvent<HTMLElement>) => {
      if (!event.isPrimary) return;
      clear();
      held.current = null;
      setAnchor(null);
      if (event.pointerType !== "touch") return;
      const target = event.currentTarget;
      timer.current = setTimeout(() => {
        held.current = target;
        setAnchor(target);
      }, HOLD_MS);
    },
    up: (event: PointerEvent<HTMLElement>) => {
      if (!event.isPrimary) return;
      clear();
      if (!held.current) return;
      const target = event.currentTarget;
      timer.current = setTimeout(() => {
        held.current = null;
        release(target);
      }, STAY_MS);
    },
    cancel,
    suppressClick: () => held.current !== null,
  };
}

/**
 * Where a held square's tip stands in the list as it is now. A letter arriving before a held square moves its
 * index in the DOM only at the next commit, so a square that carries an id names its tip by that id; a square
 * without one falls to its index. An id or an index no longer in the list has no place, and no tip.
 */
function tipPlace(anchor: HTMLElement, ids: readonly string[] | undefined): number {
  const id = anchor.dataset.messageId;
  return id && ids ? ids.indexOf(id) : Number(anchor.dataset.square);
}

/** The words the anchor's square says in the tip, or nothing when it has no place or no tip. */
export function tipText(
  anchor: HTMLElement,
  ids: readonly string[] | undefined,
  tips: readonly ReactNode[] | undefined,
): ReactNode | undefined {
  return tips?.[tipPlace(anchor, ids)];
}

export function SquareTip({ anchor, children }: { anchor: HTMLElement; children: ReactNode }) {
  const renderPortal = useContext(portalRenderer);
  const chip = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = chip.current;
    const win = anchor.ownerDocument.defaultView;
    if (!element || !win) return;
    const place = () => {
      const rect = cssRect(anchor);
      const viewport = cssViewport(win);
      const rightEdge = viewport.width - element.offsetWidth - EDGE;
      const bottomEdge = viewport.height - element.offsetHeight - EDGE;
      const below = rect.bottom + GAP;
      const above = rect.top - GAP - element.offsetHeight;
      const top = between(EDGE, bottomEdge, below > bottomEdge && above >= EDGE ? above : below);
      const left = between(EDGE, rightEdge, rect.left - EDGE);
      element.style.top = `${top}px`;
      element.style.left = `${left}px`;
    };
    place();
    win.addEventListener("scroll", place, true);
    win.addEventListener("resize", place);
    return () => {
      win.removeEventListener("scroll", place, true);
      win.removeEventListener("resize", place);
    };
  }, [anchor, children]);
  const overlayRoot = anchor.closest<HTMLElement>(".oh-root") ?? anchor.ownerDocument.body;
  return renderPortal(
    <span className="oh-popover-surface oh-square-tip" ref={chip} role="tooltip" aria-hidden="true">
      {children}
    </span>,
    overlayRoot,
  );
}
