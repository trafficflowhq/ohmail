import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { cssPoint, cssRect } from "../../base/ui-zoom.js";
import { isComposingKey } from "../../base/Overlays/composing-key.js";
import "./column-handle.css";

export interface ColumnHandleProps {
  /** The column whose width it sets: it stands at that column's far edge. */
  column: "rail" | "list";
  /** Its name: "Sidebar width". */
  label: string;
  /** The column's width now, in px, and the widths it may have. */
  value: number;
  min: number;
  max: number;
  /** When the rendered track can differ from value, use its measured width to start a drag or a step of the arrows. */
  resizeTarget?: RefObject<HTMLElement | null>;
  onChange?: (width: number) => void;
  /** A double press: back to the theme's own width. */
  onReset?: () => void;
}

/* What one key moves it. */
const STEP = 16;

/** A drag under way: where it began, and how to let go of what it holds on the page. */
interface Drag {
  x: number;
  width: number;
  release: () => void;
}

/**
 * The width asked for last, until a frame has drawn it: WebKit measures the old track up to then, even once the new
 * width is set, and quick or held arrows would all step from the same place.
 */
function useUndrawnWidth() {
  const asked = useRef<number | null>(null);
  const frame = useRef(0);
  const settle = useCallback(() => {
    cancelAnimationFrame(frame.current);
    asked.current = null;
  }, []);
  const ask = (width: number) => {
    settle();
    asked.current = width;
    frame.current = requestAnimationFrame(() => {
      frame.current = requestAnimationFrame(settle);
    });
  };
  useLayoutEffect(() => settle, [settle]);
  return { ask, settle, width: () => asked.current };
}

/** The width the column stands at now, followed as it changes. */
function useDrawnWidth(value: number, resizeTarget: ColumnHandleProps["resizeTarget"]) {
  const [drawn, setDrawn] = useState(value);
  /* What a drag or an arrow step starts from: the drawn track's width when it measures, else the value. */
  const strideFrom = useCallback(() => {
    const width = resizeTarget?.current ? cssRect(resizeTarget.current).width : 0;
    return Number.isFinite(width) && width > 0 ? width : value;
  }, [resizeTarget, value]);
  useLayoutEffect(() => {
    const target = resizeTarget?.current;
    if (!target) return;
    setDrawn(strideFrom());
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setDrawn(strideFrom()));
    observer.observe(target);
    return () => observer.disconnect();
  }, [resizeTarget, strideFrom]);
  return { drawn, strideFrom };
}

/** A person's own width for a column. Nothing is drawn at rest. Desktop only. */
export function ColumnHandle({
  column,
  label,
  value,
  min,
  max,
  resizeTarget,
  onChange,
  onReset,
}: ColumnHandleProps) {
  const from = useRef<Drag | null>(null);
  const [dragging, setDragging] = useState(false);
  const { drawn, strideFrom } = useDrawnWidth(value, resizeTarget);
  const clamp = (width: number) => Math.max(min, Math.min(max, Math.round(width)));
  const undrawn = useUndrawnWidth();
  const set = (width: number) => {
    const next = clamp(width);
    undrawn.ask(next);
    onChange?.(next);
  };
  /* A handle that leaves the page mid-drag lets go of what the drag held. */
  useLayoutEffect(() => () => from.current?.release(), []);

  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    /* A press the page has already refused, or one that ends a word being composed (keyCode 229), belongs elsewhere. */
    if (event.defaultPrevented || isComposingKey(event.nativeEvent)) return;
    /* Alt or Command belongs to the browser or window manager (Back, Forward, tab moves), never to this column. */
    if (event.altKey || event.metaKey) return;
    /* A lone Enter gives the theme's own width, as a double press does; a key held down resets once, not again. */
    if (event.key === "Enter" && onReset) {
      if (event.repeat || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      undrawn.settle();
      onReset();
      return;
    }
    /* Ctrl with Home or End is the document's own navigation (start and end of the page), never this column's. */
    if (event.ctrlKey && (event.key === "Home" || event.key === "End")) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      set((undrawn.width() ?? strideFrom()) + (event.key === "ArrowLeft" ? -STEP : STEP));
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      set(event.key === "Home" ? min : max);
    }
  };
  const end = () => {
    const drag = from.current;
    if (!drag) return;
    from.current = null;
    drag.release();
    setDragging(false);
  };
  const down = (event: PointerEvent<HTMLDivElement>) => {
    const handle = event.currentTarget;
    /* Only the primary button drags: a secondary press belongs to the page (a context menu, middle-click paste). */
    if (event.button !== 0) return;
    /* A press here is a drag, never the start of a selection: let through, WebKit (the desktop's engine) selects from
       the handle across the list or the letter as the pointer passes over them, and drops a person's own selection
       as the handle takes the focus. Prevented, the focus and a person's selection stay where they were, as a divider
       of the system's own leaves them; Tab still reaches the handle for its keys. */
    event.preventDefault();
    end();
    /* While it is held nothing of the page starts a selection, and a window that loses the focus (its pointer let go
       where the page never hears it) ends the drag. */
    const page = handle.ownerDocument;
    const view = page.defaultView;
    const refuse = (selecting: Event) => selecting.preventDefault();
    page.addEventListener("selectstart", refuse, true);
    view?.addEventListener("blur", end);
    from.current = {
      x: cssPoint(event).x,
      width: strideFrom(),
      release: () => {
        page.removeEventListener("selectstart", refuse, true);
        view?.removeEventListener("blur", end);
        handle.dispatchEvent(new CustomEvent("oh-column-drag", { bubbles: true, detail: false }));
      },
    };
    handle.setPointerCapture?.(event.pointerId);
    setDragging(true);
    handle.dispatchEvent(new CustomEvent("oh-column-drag", { bubbles: true, detail: true }));
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (from.current) set(from.current.width + cssPoint(event).x - from.current.x);
  };

  return (
    <div
      className="oh-columnhandle"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={clamp(resizeTarget ? drawn : value)}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-keyshortcuts={onReset ? "Enter" : undefined}
      data-column={column}
      data-dragging={dragging ? "" : undefined}
      onKeyDown={key}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={onReset}
    />
  );
}
