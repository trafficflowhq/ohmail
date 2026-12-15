import { useEffect, useRef, type DOMAttributes, type RefObject } from "react";
import type { OpenPanel } from "./panel-verbs.js";

const triggerOf = (target: EventTarget | null) =>
  target instanceof Element
    ? target.closest<HTMLButtonElement>("button[data-circle], button[data-more]")
    : null;

function groupOf(button: HTMLButtonElement) {
  return button.hasAttribute("data-more") ? "more" : button.dataset.id === "later" ? "later" : "place";
}

function focusGroup(trigger: HTMLElement) {
  const popup = trigger.ownerDocument.querySelector("[data-toolbar-menu] .oh-menu");
  const first =
    popup?.querySelector<HTMLElement>('[aria-checked="true"]') ??
    popup?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)');
  first?.focus({ preventScroll: true });
}

export function usePillGroups(
  enabled: boolean,
  phone: boolean,
  {
    menu,
    setMenu,
    anchor,
  }: { menu: OpenPanel; setMenu: (which: OpenPanel) => void; anchor: RefObject<HTMLElement | null> },
  card?: (at: HTMLElement) => void,
): DOMAttributes<HTMLDivElement> {
  const hovering = useRef(false);
  /* The group the pointer opened: a tap sends its mouseover and its click at once, before the menu is drawn. */
  const hovered = useRef<OpenPanel>(null);
  const leave = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const consumed = useRef(false);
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
  useEffect(
    () => () => {
      clearTimeout(leave.current);
      clearTimeout(hold.current);
    },
    [],
  );
  const endHold = () => clearTimeout(hold.current);
  if (!enabled) return {};
  return {
    onMouseOver(event) {
      if (phone) return;
      const trigger = triggerOf(event.target);
      if (!trigger && !(event.target instanceof Element && event.target.closest(".oh-menu"))) return;
      clearTimeout(leave.current);
      if (!trigger || (menu && !hovering.current)) return;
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
      if (consumed.current || (hovering.current && hovered.current === groupOf(trigger))) {
        event.preventDefault();
        event.stopPropagation();
      }
      consumed.current = false;
      hovering.current = false;
    },
    onKeyDownCapture(event) {
      const trigger = triggerOf(event.target);
      if (!trigger || !["ArrowUp", "Enter", " "].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      clearTimeout(leave.current);
      hovering.current = false;
      anchor.current = trigger;
      if (menu === groupOf(trigger)) focusGroup(trigger);
      setMenu(groupOf(trigger));
    },
    onContextMenu(event) {
      const trigger = triggerOf(event.target);
      if (trigger?.dataset.id !== "place" || !card) return;
      if (consumed.current) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      clearTimeout(hold.current);
      setMenu(null);
      card(trigger);
    },
    onPointerDown(event) {
      consumed.current = false;
      const trigger = triggerOf(event.target);
      if (event.pointerType !== "touch" || trigger?.dataset.id !== "place" || !card) return;
      clearTimeout(hold.current);
      hold.current = setTimeout(() => {
        consumed.current = true;
        setMenu(null);
        card(trigger);
      }, 520);
    },
    onPointerOut: endHold,
    onPointerUp: endHold,
    onPointerCancel: endHold,
  };
}
