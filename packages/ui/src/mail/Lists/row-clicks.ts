import type { HTMLAttributes, MouseEvent } from "react";
import { keepsNativeContextMenu } from "../../base/index.js";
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
