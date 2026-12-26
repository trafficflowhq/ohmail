import type { KeyboardEvent } from "react";
import { revealMenuRow } from "./menu-choices.js";
import { closeTopmost } from "./overlay-escape.js";
import { cycleTab } from "./overlay-focus.js";
import type { MenuProps } from "./Menu.js";

export const ITEM = '[role^="menuitem"]:not(:disabled)';
const visible = (el: HTMLElement) => getComputedStyle(el).display !== "none";
const menuItems = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>(ITEM)];
export const checkedStop = (el: HTMLElement) =>
  menuItems(el).find((row) => row.getAttribute("aria-checked") === "true" && visible(row));
export const firstStop = (el: HTMLElement) =>
  menuItems(el).find(visible) ?? [...el.querySelectorAll<HTMLElement>("button:not(:disabled)")].find(visible);

function focusMenuRow(box: HTMLElement, row: HTMLElement | undefined): void {
  if (!row) return;
  row.focus({ preventScroll: true });
  revealMenuRow(box.querySelector<HTMLElement>(".oh-menu-scroll") ?? box, row);
}

function moveMenuFocus(box: HTMLElement, key: string): void {
  const items = menuItems(box).filter(visible);
  const at = items.indexOf(box.ownerDocument.activeElement as HTMLElement);
  const move = key === "ArrowDown" ? 1 : -1;
  // From no focused row (say, the filter field) up means the last choice, like End.
  const to =
    key === "Home"
      ? 0
      : key === "End" || (at < 0 && key === "ArrowUp")
        ? items.length - 1
        : (at + move + items.length) % items.length;
  focusMenuRow(box, items[to]);
}

export function repairMenuFocus(box: HTMLElement, held: HTMLElement, onClose: () => void): void {
  const { activeElement, body, documentElement } = box.ownerDocument;
  if (activeElement && activeElement !== held && activeElement !== body && activeElement !== documentElement)
    return;
  const items = menuItems(box);
  const at = items.indexOf(held);
  if (at >= 0 && visible(held)) return;
  const next = items.slice(at + 1).find(visible) ?? items.slice(0, Math.max(0, at)).reverse().find(visible);
  if (next) focusMenuRow(box, next);
  else onClose();
}

function claimKey(e: KeyboardEvent<HTMLDivElement>): void {
  e.preventDefault();
  e.stopPropagation();
  e.nativeEvent.stopImmediatePropagation();
}

export function menuKeys(
  e: KeyboardEvent<HTMLDivElement>,
  dialog: boolean,
  onClose: MenuProps["onClose"],
  onKey: MenuProps["onKey"],
  toolbarMenu?: boolean,
): void {
  const el = e.currentTarget;
  if (dialog || onKey) e.stopPropagation();
  if (onKey?.(e)) return;
  if (
    toolbarMenu &&
    /^[a-z]$/i.test(e.key) &&
    !e.repeat &&
    !e.nativeEvent.isComposing &&
    !e.altKey &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.shiftKey
  ) {
    const row = [...el.querySelectorAll<HTMLButtonElement>("button[aria-keyshortcuts]")].find(
      (item) => item.getAttribute("aria-keyshortcuts")?.toLowerCase() === e.key.toLowerCase(),
    );
    if (row) {
      claimKey(e);
      row.click();
      return;
    }
  }
  if (e.key === "Escape") {
    claimKey(e);
    closeTopmost();
  } else if (e.key === "Tab") {
    if (dialog) cycleTab(e, el);
    else onClose();
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
    // An open word belongs to the input method: it keeps the arrows, so nothing here moves or claims.
    if (
      e.target instanceof HTMLInputElement &&
      (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)
    ) {
      e.stopPropagation();
      return;
    }
    if (e.target instanceof HTMLInputElement && (e.target.type === "date" || e.target.type === "time")) {
      e.stopPropagation();
      return;
    }
    // Home and End in a text or search field move the caret, not the selection.
    if (
      e.target instanceof HTMLInputElement &&
      (e.key === "Home" || e.key === "End") &&
      (e.target.type === "text" || e.target.type === "search")
    ) {
      e.stopPropagation();
      return;
    }
    // With Ctrl, Meta or Alt, Home and End stay browser document jumps: block app
    // shortcuts but move no focus, and claim nothing twice if dialog or onKey did.
    if ((e.ctrlKey || e.metaKey || e.altKey) && (e.key === "Home" || e.key === "End")) {
      if (!dialog && !onKey) e.stopPropagation();
      return;
    }
    moveMenuFocus(el, e.key);
    claimKey(e);
  } else if (e.key.length === 1 && e.key !== " " && !e.metaKey && !e.ctrlKey && !e.altKey) {
    // Keep typing local without blocking the default action of an input inside the menu.
    e.stopPropagation();
    e.nativeEvent.stopImmediatePropagation();
  }
}
