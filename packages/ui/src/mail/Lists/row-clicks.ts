import type { HTMLAttributes, KeyboardEvent, MouseEvent } from "react";
import { isContextMenuKey, keepsNativeContextMenu } from "../../base/Overlays/menu-place.js";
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

export function rowContextMenu(onMenu: RowProps["onMenu"]) {
  const menu = onMenu
    ? (event: MouseEvent<HTMLDivElement>) => {
        if (event.defaultPrevented || keepsNativeContextMenu(event.target)) return;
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
  return { menu, openKeyMenu };
}

export function rowEvents(props: RowProps, press: RowProps["onOpen"]) {
  const { onContact, onMenu } = props;
  const { menu, openKeyMenu } = rowContextMenu(onMenu);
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
    if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    if (press) (props.onKeyboardOpen ?? press)();
  };
  const contact =
    onContact || props.contactHref
      ? (event: MouseEvent<HTMLElement>) => {
          event.stopPropagation();
          if (!onContact) return;
          if (props.contactHref) {
            if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
              return;
            event.preventDefault();
          }
          onContact(event.currentTarget);
        }
      : undefined;
  return { menu, key, contact, openKeyMenu };
}
