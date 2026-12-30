import {
  applyTextSize as applyAtRoot,
  onOtherWindowTextSize,
  setTextSize as setAtRoot,
  type TextSize,
} from "@ohmail/app-logic/text/text-size";

export * from "@ohmail/app-logic/text/text-size";

function textRoot(): HTMLElement | null {
  return typeof document === "undefined" ? null : document.documentElement;
}

export function applyTextSize(size: TextSize): void {
  applyAtRoot(size, textRoot());
}

export function setTextSize(size: TextSize): void {
  setAtRoot(size, textRoot());
}

/* The window-wide follower, armed when this module first loads: another window's saved size is
   stamped on this document's root through the same door as a press here, and never written back. */
const stopFollowing = onOtherWindowTextSize(applyTextSize);

/** Taken down with the app, as the other window-wide listeners are. */
export function stopWindowTextSizeFollowing(): void {
  stopFollowing();
}
