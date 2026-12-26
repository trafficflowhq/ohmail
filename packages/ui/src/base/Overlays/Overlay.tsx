import { useContext, useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { isComposingKey } from "./composing-key.js";
import { closeTopmost, useOverlayEscape } from "./overlay-escape.js";
import { cycleTab, useOverlayFocus } from "./overlay-focus.js";
import { portalRenderer } from "./portal-renderer.js";
import "./overlay.css";

export interface OverlayProps {
  open: boolean;
  /** Place the overlay above a containing panel that clips its children. */
  portal?: boolean;
  /** A panel being pulled into view, before it takes focus or becomes modal. */
  preview?: boolean;
  panelRef?: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  /** Whether a press outside closes the question. Escape always closes it. */
  dismissOnScrim?: boolean;
  /** Keep the document outside the overlay inert until it closes. */
  inertBackground?: boolean;
  /** Its name, said to a screen reader: the words, or the id of the node that holds them. */
  label?: string;
  labelledBy?: string;
  /** The id of the part that explains the decision. */
  describedBy?: string;
  role?: "dialog" | "alertdialog";
  /** The part that stands on the scrim: its own class draws it. */
  className: string;
  /** Fade the scrim with the panel, or just its backdrop. Omitted: the backdrop is steady. */
  scrimMotion?: "together" | "backdrop";
  /** Where it stands: in the middle, or under the window's top. */
  place?: "top" | "start";
  /** What takes the keys as it opens. Left out: its first button. */
  first?: (box: HTMLElement) => HTMLElement | null | undefined;
  returnFocus?: () => HTMLElement | null;
  /** The part's own keys, asked before Esc and Tab. True: the key was taken. */
  onKey?: (e: KeyboardEvent<HTMLDivElement>) => boolean;
  children: ReactNode;
}

const firstButton = (box: HTMLElement) => box.querySelector<HTMLElement>("button:not(:disabled)");

/**
 * The frame of everything that stands over the whole window: a scrim, and one modal part on it. The
 * keys land in the part and stay inside; Esc (wherever the keys are, the topmost first) and a press on
 * the scrim close it, and the keys go back to what opened it. A key pressed over it is never the window's
 * underneath.
 */
export function Overlay({
  open,
  portal,
  preview = false,
  panelRef,
  onClose,
  dismissOnScrim = true,
  inertBackground = false,
  label,
  labelledBy,
  describedBy,
  role = "dialog",
  className,
  scrimMotion,
  place,
  first,
  returnFocus,
  onKey,
  children,
}: OverlayProps) {
  const renderPortal = useContext(portalRenderer);
  const ownBox = useRef<HTMLDivElement | null>(null);
  const box = panelRef ?? ownBox;
  useOverlayFocus(open, box, first ?? firstButton, returnFocus, false, inertBackground);
  useOverlayEscape(open, box, onClose);
  if (!open && !preview) return null;

  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    // An Escape mid-composition finishes the candidate, not the overlay: leave it to the browser.
    if (e.key === "Escape" && isComposingKey(e.nativeEvent)) return;
    if (onKey?.(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeTopmost();
    } else cycleTab(e, e.currentTarget);
  };

  const drawn = (
    <div className="oh-over" inert={!open || undefined} aria-hidden={!open || undefined}>
      <div
        className="oh-scrim"
        data-scrim=""
        data-scrim-motion={scrimMotion}
        data-place={place}
        onPointerDown={(e) => {
          if (!dismissOnScrim || e.target !== e.currentTarget) return;
          // The backdrop's default focus change would run after close restores focus.
          e.preventDefault();
          if (e.pointerType !== "touch") onClose();
        }}
        onClick={(e) => {
          if (!dismissOnScrim || e.target !== e.currentTarget) return;
          // Keep the scrim under a finger until the tap's click has landed.
          e.stopPropagation();
          onClose();
        }}
      >
        <div
          ref={box}
          className={`oh-overlay ${className}`}
          role={role}
          aria-modal={open || undefined}
          aria-label={label}
          aria-labelledby={labelledBy}
          aria-describedby={describedBy}
          tabIndex={-1}
          onKeyDown={keys}
        >
          {children}
        </div>
      </div>
    </div>
  );
  return portal ? (typeof document === "undefined" ? null : renderPortal(drawn, document.body)) : drawn;
}
