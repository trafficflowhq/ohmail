import { useRef, type HTMLAttributes, type KeyboardEvent, type MouseEvent } from "react";
import {
  isContextMenuKey,
  isNativeMenuControl,
  keepsNativeContextMenu,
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
function useRowContextMenu(onMenu: RowProps["onMenu"]) {
  const mayPickWord = useRef(false);
  const captureSelection = (event: MouseEvent<HTMLDivElement>) => {
    const contextClick = event.button === 2 || (event.button === 0 && event.ctrlKey);
    const row = event.currentTarget;
    const selection = contextClick && row.ownerDocument.getSelection();
    mayPickWord.current =
      !!selection && (selection.isCollapsed || !selection.getRangeAt(0).intersectsNode(row));
  };
  const menu = onMenu
    ? (event: MouseEvent<HTMLDivElement>) => {
        const picked = mayPickWord.current;
        mayPickWord.current = false;
        if (event.defaultPrevented || isNativeMenuControl(event.target)) return;
        if (keepsNativeContextMenu(event.target)) {
          if (!picked) return;
          event.currentTarget.ownerDocument.getSelection()?.removeAllRanges();
        }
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
  return { menu, openKeyMenu, captureSelection: onMenu ? captureSelection : undefined };
}

export function useRowEvents(props: RowProps, press: RowProps["onOpen"]) {
  const { onMenu } = props;
  const { menu, openKeyMenu, captureSelection } = useRowContextMenu(onMenu);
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
  return { menu, key, openKeyMenu, captureSelection };
}
