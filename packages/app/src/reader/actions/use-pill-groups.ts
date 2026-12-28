import { useEffect, useRef, type DOMAttributes, type KeyboardEvent, type RefObject } from "react";
import { chordMatches } from "@ohmail/app-logic/keys";
import { isComposingKey } from "@ohmail/ui/base";
import { freshPress } from "../../frame/chords.js";
import type { OpenPanel } from "./panel-verbs.js";

/* The keys the bar's menu buttons claim; every other gesture is left to whoever else wants it. */
const PILL_KEYS = ["ArrowUp", "Enter", " "];

const triggerOf = (target: EventTarget | null) =>
  target instanceof Element
    ? target.closest<HTMLButtonElement>("button[data-circle], button[data-more]")
    : null;

/** The button to open a menu for, or null: not a trigger, already claimed, mid-composition, or another chord. */
function pillTrigger(event: KeyboardEvent<HTMLDivElement>): HTMLButtonElement | null {
  const trigger = triggerOf(event.target);
  if (!trigger || event.defaultPrevented || isComposingKey(event.nativeEvent)) return null;
  return PILL_KEYS.some((chord) => chordMatches(chord, event.nativeEvent)) ? trigger : null;
}

function groupOf(button: HTMLButtonElement) {
  return button.hasAttribute("data-more") ? "more" : button.dataset.id === "later" ? "later" : "place";
}

/**
 * Where the pointer last moved on each page. A letter that leaves draws the next one's bar under a resting pointer, and
 * the browser says so with a mouseover at that same place: only the pointer's own way onto a button opens its menu.
 */
const pointerAt = new WeakMap<Document, { x: number; y: number }>();

function usePointerNotes(stop: RefObject<HTMLElement | null>, on: boolean) {
  useEffect(() => {
    const page = stop.current?.ownerDocument;
    if (!on || !page) return;
    /* Own listener per bar: a shared one is deduplicated, so the first bar's cleanup would silence the rest. */
    const notePointer = (event: MouseEvent) => pointerAt.set(page, { x: event.clientX, y: event.clientY });
    page.addEventListener("mousemove", notePointer, { capture: true, passive: true });
    return () => page.removeEventListener("mousemove", notePointer, true);
  }, [on, stop]);
}

function restingPointer(event: { clientX: number; clientY: number; currentTarget: Element }): boolean {
  const at = pointerAt.get(event.currentTarget.ownerDocument);
  return at !== undefined && at.x === event.clientX && at.y === event.clientY;
}

function focusGroup(trigger: HTMLElement) {
  const popup = trigger.ownerDocument.querySelector("[data-toolbar-menu] .oh-menu");
  const first =
    popup?.querySelector<HTMLElement>('[role^="menuitem"][aria-checked="true"]:not(:disabled)') ??
    popup?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)');
  first?.focus({ preventScroll: true });
}

/* A cancelled touch means the finger never settled: the follow-up click must reach the button again. */
const cancelHold = (endHold: () => void, consumed: RefObject<HTMLButtonElement | null>) => {
  endHold();
  consumed.current = null;
};

/* Retiring the hold ends a pending touch: no timer left and no pending mark left. */
const retireHold = (hold: RefObject<ReturnType<typeof setTimeout> | undefined>) => {
  clearTimeout(hold.current);
  hold.current = undefined;
};

/* One way to finish the touch on Place: retire the timer, mark the trigger consumed, close the menu, open its contact once. */
const finishHold = (
  hold: RefObject<ReturnType<typeof setTimeout> | undefined>,
  consumed: RefObject<HTMLButtonElement | null>,
  setMenu: (which: OpenPanel) => void,
  card: (at: HTMLElement) => void,
  trigger: HTMLButtonElement,
) => {
  retireHold(hold);
  consumed.current = trigger;
  setMenu(null);
  card(trigger);
};

/* Only the first finger's touch on Place arms a hold; every other pointer just ends what was pending. */
function armsHold(
  event: { pointerType: string; isPrimary: boolean },
  trigger: HTMLButtonElement | null,
): trigger is HTMLButtonElement {
  return event.pointerType === "touch" && event.isPrimary !== false && trigger?.dataset.id === "place";
}

interface PillMenus {
  stop: RefObject<HTMLElement | null>;
  menu: OpenPanel;
  setMenu: (which: OpenPanel) => void;
  anchor: RefObject<HTMLElement | null>;
}

export function usePillGroups(
  enabled: boolean,
  phone: boolean,
  { stop, menu, setMenu, anchor }: PillMenus,
  card?: (at: HTMLElement) => void,
): DOMAttributes<HTMLDivElement> {
  const hovering = useRef(false);
  /* The group the pointer opened: a tap sends its mouseover and its click at once, before the menu is drawn. */
  const hovered = useRef<OpenPanel>(null);
  const leave = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const consumed = useRef<HTMLButtonElement | null>(null);
  usePointerNotes(stop, enabled && !phone);
  const active = enabled && (menu === "later" || menu === "place" || menu === "more");
  useEffect(() => {
    if (!active) {
      hovering.current = false;
      clearTimeout(leave.current);
      return;
    }
    const outside = (event: PointerEvent) => {
      const target = event.target;
      const root = anchor.current?.closest(".rd-stop");
      if (
        target instanceof Element &&
        ((root?.contains(target) && triggerOf(target)) || target.closest("[data-toolbar-menu] .oh-menu"))
      )
        return;
      setMenu(null);
    };
    const doc = anchor.current?.ownerDocument;
    doc?.addEventListener("pointerdown", outside, true);
    return () => doc?.removeEventListener("pointerdown", outside, true);
  }, [active, anchor, setMenu]);
  const endHold = () => retireHold(hold);
  useEffect(
    () => () => {
      clearTimeout(leave.current);
      endHold();
    },
    [],
  );
  /* A hold that outlives the bar would still open the contact: retire it the moment the bar goes. */
  useEffect(() => {
    if (!enabled) endHold();
  }, [enabled]);
  if (!enabled) return {};
  return {
    onMouseOver(event) {
      if (phone) return;
      const trigger = triggerOf(event.target);
      if (!trigger && !(event.target instanceof Element && event.target.closest(".oh-menu"))) return;
      clearTimeout(leave.current);
      if (!trigger || (menu && !hovering.current) || restingPointer(event)) return;
      anchor.current = trigger;
      hovering.current = true;
      hovered.current = groupOf(trigger);
      setMenu(hovered.current);
    },
    onMouseOut() {
      if (!hovering.current) return;
      clearTimeout(leave.current);
      leave.current = setTimeout(() => {
        hovering.current = false;
        setMenu(null);
      }, 80);
    },
    onClickCapture(event) {
      const trigger = triggerOf(event.target);
      clearTimeout(leave.current);
      if (!trigger) {
        hovering.current = false;
        return;
      }
      /* A click with no pointer detail is an assistive activation, not the touch's follow-up: leave it open. */
      const followUp = event.detail !== 0 && consumed.current === trigger;
      if (followUp || (hovering.current && hovered.current === groupOf(trigger))) {
        event.preventDefault();
        event.stopPropagation();
      }
      consumed.current = null;
      hovering.current = false;
    },
    onKeyDownCapture(event) {
      const trigger = pillTrigger(event);
      if (!trigger) return;
      event.preventDefault();
      event.stopPropagation();
      if (!freshPress(event.nativeEvent)) return;
      clearTimeout(leave.current);
      hovering.current = false;
      anchor.current = trigger;
      if (menu === groupOf(trigger)) focusGroup(trigger);
      setMenu(groupOf(trigger));
    },
    onContextMenu(event) {
      const trigger = triggerOf(event.target);
      if (trigger?.dataset.id !== "place" || !card) return;
      if (consumed.current === trigger) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      /* A context gesture while the touch is still pending ends the hold and claims the follow-up click. */
      if (hold.current !== undefined) return finishHold(hold, consumed, setMenu, card, trigger);
      setMenu(null);
      card(trigger);
    },
    onPointerDown(event) {
      cancelHold(endHold, consumed);
      const trigger = triggerOf(event.target);
      if (!card || !armsHold(event, trigger)) return;
      hold.current = setTimeout(() => finishHold(hold, consumed, setMenu, card, trigger), 520);
    },
    onPointerOut: endHold,
    onPointerUp: endHold,
    onPointerCancel: () => cancelHold(endHold, consumed),
  };
}
