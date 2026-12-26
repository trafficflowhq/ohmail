import type { HTMLAttributes, KeyboardEvent, MouseEvent } from "react";
import {
  isContextMenuKey,
  keepsNativeContextMenu,
  keepsNativeMenuOnPress,
  noteContextPress,
} from "../../base/Overlays/menu-place.js";
import { cssPoint, cssRect } from "../../base/ui-zoom.js";
import type { RowProps } from "./Row.js";

/** Capture handlers for a list's touch hold. */
export type RowHoldProps = Pick<
  HTMLAttributes<HTMLDivElement>,
  | "onPointerDownCapture"
  | "onPointerMoveCapture"
  | "onPointerUpCapture"
  | "onPointerCancelCapture"
  | "onClickCapture"
  | "onContextMenuCapture"
>;

/** Enter and Space press the focused button. List shortcuts still work when a menu returns focus. */
export function rowButtonKey(event: KeyboardEvent<HTMLButtonElement>): void {
  if (event.key === "Enter" || event.key === " ") event.stopPropagation();
}

export function rowClickProps(
  selection: RowProps["selection"],
  press: (() => void) | undefined,
  openWindow: (() => void) | undefined,
) {
  if (selection?.active)
    return {
      onMouseDown: (event: MouseEvent<HTMLDivElement>) => {
        if (event.button === 0 && event.shiftKey) event.preventDefault();
      },
      onClick: (event: MouseEvent<HTMLDivElement>) => selection.onPress(event.shiftKey),
    };
  if (!openWindow) return { onClick: press };
  const rowSurface = (event: MouseEvent<HTMLDivElement>) =>
    !event.defaultPrevented &&
    !keepsNativeContextMenu(event.target) &&
    !(event.target instanceof Element && event.target.closest("a, button"));
  return {
    onClick: (event: MouseEvent<HTMLDivElement>) => {
      if (event.detail < 2 || !rowSurface(event)) press?.();
    },
    // A double click on a letter opens a window. Keep the browser from selecting a word on the second down.
    onMouseDown: (event: MouseEvent<HTMLDivElement>) => {
      if (event.detail === 2 && rowSurface(event)) event.preventDefault();
    },
    onDoubleClick: (event: MouseEvent<HTMLDivElement>) => {
      if (event.button === 0 && rowSurface(event)) openWindow();
    },
  };
}

// WebKit can select a word under the pointer before it sends the row's context menu event.
function rowContextMenu(onMenu: RowProps["onMenu"]) {
  const menu = onMenu
    ? (event: MouseEvent<HTMLDivElement>) => {
        const keep = keepsNativeMenuOnPress(event);
        if (event.defaultPrevented || keep) return;
        event.preventDefault();
        onMenu(cssPoint(event), event.currentTarget);
      }
    : undefined;
  const openKeyMenu = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!onMenu || event.defaultPrevented || !isContextMenuKey(event) || keepsNativeContextMenu(event.target))
      return;
    event.preventDefault();
    const target = event.target instanceof HTMLElement ? event.target : event.currentTarget;
    const rect = cssRect(target);
    onMenu({ x: rect.left, y: rect.bottom }, event.currentTarget);
  };
  return { menu, openKeyMenu, captureSelection: onMenu ? noteContextPress : undefined };
}

export function rowEvents(props: RowProps, press: RowProps["onOpen"]) {
  const { onMenu } = props;
  const { menu, openKeyMenu, captureSelection } = rowContextMenu(onMenu);
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    if (props.swipe?.tray?.open && ["Escape", "Enter", " "].includes(event.key)) {
      event.preventDefault();
      props.swipe.tray.close();
      return;
    }
    if (onMenu && isContextMenuKey(event)) {
      openKeyMenu(event);
      return;
    }
    // Shift Space scrolls the list: leave it to the browser, do not open the row.
    if (event.key === " " && event.shiftKey) return;
    if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    // A held key is one press: its repeats open nothing again.
    if (press && !event.repeat) (props.onKeyboardOpen ?? press)();
  };
  return { menu, key, openKeyMenu, captureSelection };
}

/** How long the pointer is on a row before its verbs, which came with it, can have been seen and aimed at. */
const SEEN_MS = 350;
/** After a press the next row comes under the resting pointer: whoever goes down a list so means the verb again. */
const RESTING = 4;
let pressed: { x: number; y: number } | null = null;
/** The pointer went: where it pressed is no place it rests at, wherever it comes back to. */
const goes = (event: PointerEvent): void => {
  if (pressed && near(pressed, cssPoint(event))) return;
  pressed = null;
  window.removeEventListener("pointermove", goes, true);
};
const near = (a: { x: number; y: number }, b: { x: number; y: number }): boolean =>
  Math.abs(a.x - b.x) <= RESTING && Math.abs(a.y - b.y) <= RESTING;
const entered = new WeakMap<Element, number>();

/** On a row's slot: when the pointer came. */
export const noteRowEntered = (event: { currentTarget: Element }): void => {
  entered.set(event.currentTarget, performance.now());
};

/** Whether a click on a row's verb was meant for it: by the keys, on a row whose verbs stood already, or after a look. */
export function wasAimedAt(
  event: { currentTarget: Element; detail: number } & Parameters<typeof cssPoint>[0],
): boolean {
  const now = performance.now();
  const slot = event.currentTarget.closest(".oh-row-slot");
  const at = slot ? entered.get(slot) : undefined;
  const seen = at === undefined || slot!.hasAttribute("data-cursor") || now - at >= SEEN_MS;
  const here = cssPoint(event);
  const rested = pressed !== null && near(pressed, here);
  const aimed = event.detail === 0 || seen || rested;
  pressed = aimed ? here : null;
  if (aimed) window.addEventListener("pointermove", goes, true);
  return aimed;
}
