import type { KeyboardEvent } from "react";
import { revealMenuRow } from "./menu-choices.js";
import { closeTopmost } from "./overlay-escape.js";
import { isComposingKey, consumeFirstPress } from "./composing-key.js";
import { cycleTab } from "./overlay-focus.js";
import type { MenuProps } from "./Menu.js";

const ROLE_ROW = '[role^="menuitem"]';
export const ITEM = `${ROLE_ROW}:not(:disabled)`;
const visible = (el: HTMLElement) => getComputedStyle(el).display !== "none";
const menuItems = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>(ITEM)];
const roleRows = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>(ROLE_ROW)];
// The row a neighbour may take focus: still enabled and shown.
const eligible = (el: HTMLElement) => el.matches(ITEM) && visible(el);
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
  // Index every role row, disabled ones too: the held row may be the one that just
  // turned off, and its place decides which neighbour comes first.
  const rows = roleRows(box);
  const at = rows.indexOf(held);
  if (at >= 0 && eligible(held)) return;
  const next = rows.slice(at + 1).find(eligible) ?? rows.slice(0, Math.max(0, at)).reverse().find(eligible);
  if (next) focusMenuRow(box, next);
  else onClose();
}

function claimKey(e: KeyboardEvent<HTMLDivElement>): void {
  e.preventDefault();
  e.stopPropagation();
  e.nativeEvent.stopImmediatePropagation();
}

// A link menu item (the join row of a meeting menu) has no button activation:
// plain Space must click it once instead of scrolling the page.
function activateLinkItem(e: KeyboardEvent<HTMLDivElement>, menu: HTMLElement, dialog: boolean): boolean {
  if (e.key !== " " || e.defaultPrevented || dialog || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey)
    return false;
  const target = e.target;
  if (!(target instanceof HTMLAnchorElement)) return false;
  if (target.getAttribute("role") !== "menuitem" || !target.hasAttribute("href")) return false;
  if (!menu.contains(target)) return false;
  const first = consumeFirstPress(e);
  e.stopPropagation();
  e.nativeEvent.stopImmediatePropagation();
  if (first) target.click();
  return true;
}

export function menuKeys(
  e: KeyboardEvent<HTMLDivElement>,
  dialog: boolean,
  onClose: MenuProps["onClose"],
  onKey: MenuProps["onKey"],
  toolbarMenu?: boolean,
): void {
  const el = e.currentTarget;
  // A key that finishes a composition belongs to the input method: no menu dispatch, no onKey, no claim.
  if (isComposingKey(e.nativeEvent)) {
    e.stopPropagation();
    return;
  }
  if (dialog || onKey) e.stopPropagation();
  if (onKey?.(e)) return;
  if (activateLinkItem(e, el, dialog)) return;
  if (
    toolbarMenu &&
    /^[a-z]$/i.test(e.key) &&
    !e.repeat &&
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
    // A number, time or date field and a native select own all four keys; a text
    // or search field owns Home, End and any Shift-held arrow, to move the caret or
    // extend a selection, not the choice.
    const target = e.target;
    const ownsAll =
      target instanceof HTMLSelectElement ||
      (target instanceof HTMLInputElement && ["number", "time", "date"].includes(target.type));
    const ownsCaret =
      target instanceof HTMLInputElement &&
      (target.type === "text" || target.type === "search") &&
      (e.key === "Home" || e.key === "End" || e.shiftKey);
    if (ownsAll || ownsCaret) {
      if (!dialog && !onKey) e.stopPropagation();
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
