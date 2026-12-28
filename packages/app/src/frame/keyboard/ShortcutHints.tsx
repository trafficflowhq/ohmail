import { useEffect, useRef, useState, type ReactNode } from "react";
import { cssRect, cssViewport, uiZoom, type CssRect } from "@ohmail/app-logic/geometry";
import { isComposingKey, tipKeys } from "@ohmail/ui/base";
import { chordKeys, useModGlyph } from "@ohmail/app-logic/keys";
import { HeldChips } from "./HeldChips.js";
import { TOUCH_ONLY } from "./availability.js";
import { watchPointer } from "./pointer-watch.js";
import "./keyboard-cues.css";

const HOLD_MS = 450;
const TARGET = "[aria-keyshortcuts]";
const CONTROLS = `button, a[href], input, label, textarea, [contenteditable="true"], [role="button"], [role="tab"], [role="option"], ${TARGET}`;

function capsOf(control: HTMLElement, mod: string): string {
  if (control.dataset.shortcutHint) return control.dataset.shortcutHint;
  const chord = control.getAttribute("aria-keyshortcuts")?.trim().split(" ")[0];
  if (!chord) return "";
  const parts = chord.split("+");
  const key = parts.pop()!;
  const modifiers: Record<string, string> = {
    Control: "Ctrl",
    Meta: "⌘",
    Alt: mod === "⌘" ? "⌥" : "Alt",
    Shift: "⇧",
  };
  const printed = parts.length > 0 && key.length === 1 ? key.toUpperCase() : key;
  return (
    parts.map((part) => modifiers[part] ?? part).join("") +
    (key === "Escape" ? "Esc" : chordKeys(printed, mod).join(""))
  );
}

function bounds(control: HTMLElement, view: Window): CssRect | null {
  const viewport = cssViewport(view);
  if (
    control.closest("[hidden], [inert], [aria-hidden='true']") ||
    view.getComputedStyle(control).visibility !== "visible"
  )
    return null;
  const rect = cssRect(control);
  if (rect.width === 0 || rect.height === 0) return null;
  if (!(rect.bottom > 0 && rect.top < viewport.height && rect.right > 0 && rect.left < viewport.width))
    return null;
  // Hit testing takes viewport pixels even though the cue is placed in page CSS pixels.
  const zoom = uiZoom(control.ownerDocument);
  const x = Math.max(0, Math.min(viewport.width * zoom - 1, (rect.x + rect.width / 2) * zoom));
  const y = Math.max(0, Math.min(viewport.height * zoom - 1, (rect.y + rect.height / 2) * zoom));
  const hit = control.ownerDocument.elementFromPoint?.(x, y);
  return hit && control.contains(hit) ? rect : null;
}

function alreadyShown(control: HTMLElement, view: Window): boolean {
  return [...control.querySelectorAll(".oh-key")].some(
    (chip) => chip.getClientRects().length > 0 && view.getComputedStyle(chip).opacity !== "0",
  );
}

function heldChips(host: HTMLDivElement, view: Window, mod: string) {
  const visible = [...host.ownerDocument.querySelectorAll<HTMLElement>(CONTROLS)].flatMap((control) => {
    const rect = bounds(control, view);
    return rect ? [{ control, rect }] : [];
  });
  const entries = visible.flatMap(({ control, rect }) => {
    const cap = control.matches(TARGET) ? capsOf(control, mod) : "";
    return cap && !alreadyShown(control, view) ? [{ control, rect, cap }] : [];
  });
  return <HeldChips entries={entries} controls={visible} view={view} />;
}

function watchHold(
  view: Window,
  mod: string,
  media: MediaQueryList,
  setHeld: (held: boolean) => void,
  capture: AddEventListenerOptions,
): () => void {
  const modifier = mod === "⌘" ? "Meta" : "Control";
  const down = new Set<string>();
  // Some keyboards send no code for punctuation and pair Shift+? with a bare "/".
  // The physical code is the stable identity; the legacy number pairs press and release when it is missing.
  const identity = (event: KeyboardEvent) =>
    event.code && event.code !== "Unidentified"
      ? event.code
      : event.keyCode && event.keyCode !== 229
        ? `num-${event.keyCode}`
        : event.key;
  let timer: number | undefined;
  let held = false;
  const stop = () => {
    view.clearTimeout(timer);
    if (!held) return;
    held = false;
    setHeld(false);
  };
  const reset = () => {
    down.clear();
    stop();
  };
  view.addEventListener(
    "keydown",
    (event) => {
      if (event.repeat) {
        if (event.key !== modifier) stop();
        return;
      }
      down.add(identity(event));
      stop();
      if (
        media.matches ||
        isComposingKey(event) ||
        event.key !== modifier ||
        down.size !== 1 ||
        event.altKey ||
        event.shiftKey ||
        (modifier === "Meta" ? event.ctrlKey : event.metaKey)
      )
        return;
      timer = view.setTimeout(() => {
        held = true;
        setHeld(true);
      }, HOLD_MS);
    },
    capture,
  );
  view.addEventListener(
    "keyup",
    (event) => {
      down.delete(identity(event));
      // macOS can drop keyup for keys used in a Command chord.
      if (event.key === "Meta") down.clear();
      stop();
    },
    capture,
  );
  view.addEventListener("blur", reset, { signal: capture.signal });
  view.addEventListener("pagehide", reset, { signal: capture.signal });
  view.document.addEventListener("visibilitychange", reset, { signal: capture.signal });
  return reset;
}

function watchHints(host: HTMLDivElement, view: Window, mod: string, setChips: (chips: ReactNode) => void) {
  const media = view.matchMedia(TOUCH_ONLY);
  let frame = 0;
  let held = false;
  const observer = new MutationObserver((records) => {
    if (records.some(({ target }) => !host.contains(target))) schedule();
  });

  const render = () => {
    view.cancelAnimationFrame(frame);
    frame = 0;
    host.toggleAttribute("data-held-shortcuts", held);
    setChips(held ? heldChips(host, view, mod) : null);
  };
  const schedule = () => {
    if (held && !frame) frame = view.requestAnimationFrame(render);
  };
  const setHeld = (next: boolean) => {
    held = next;
    if (held)
      observer.observe(host.ownerDocument.body, {
        childList: true,
        subtree: true,
        attributeFilter: ["aria-keyshortcuts", "data-shortcut-hint", "hidden", "inert", "aria-hidden"],
      });
    else observer.disconnect();
    render();
  };
  const listeners = new AbortController();
  const capture = { capture: true, signal: listeners.signal };
  const cancelHold = watchHold(view, mod, media, setHeld, capture);
  const unwatch = watchPointer(media, cancelHold);
  view.addEventListener("scroll", schedule, capture);
  view.addEventListener("focusin", schedule, capture);
  view.addEventListener("focusout", schedule, capture);
  view.addEventListener("resize", schedule, { signal: listeners.signal });
  return () => {
    listeners.abort();
    unwatch();
    observer.disconnect();
    cancelHold();
    view.cancelAnimationFrame(frame);
    host.removeAttribute("data-held-shortcuts");
  };
}

/**
 * The frame’s visual layer reads the shortcut already described on each control: every key at once while the
 * modifier is held. Over one control the kit's tip says its name and its key, printed here as the held keys are.
 */
export function ShortcutHints({ enabled }: { enabled: boolean }) {
  const mod = useModGlyph();
  const layer = useRef<HTMLDivElement>(null);
  const [chips, setChips] = useState<ReactNode>(null);
  useEffect(() => {
    tipKeys((control) => capsOf(control, mod));
    return () => tipKeys(undefined);
  }, [mod]);
  useEffect(() => {
    const host = layer.current;
    const view = host?.ownerDocument.defaultView;
    if (!enabled || !host || !view || typeof view.matchMedia !== "function") return;
    return watchHints(host, view, mod, setChips);
  }, [enabled, mod]);

  return (
    <div ref={layer} className="fr-keyboard-cues" aria-hidden="true">
      {chips}
    </div>
  );
}
