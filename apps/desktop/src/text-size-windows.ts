/**
 * ANOTHER DESKTOP WINDOW'S TEXT SIZE: the entry installs the shell's page zoom as the applier
 * (the same door a Settings press here uses) and follows the size saved by another window of
 * this app without ever writing the key back — the desktop counterpart of the webapp's
 * window-wide follower in `apps/webapp/app/shell/text-size.ts`.
 */
import { applyTextSize, installTextSizeApplier, onOtherWindowTextSize } from "@ohmail/app-logic/text/text-size";
import { applyDesktopTextSize } from "./text-zoom.js";

export function armDesktopTextSize(): () => void {
  installTextSizeApplier((size) => void applyDesktopTextSize(size));
  const stopFollowing = onOtherWindowTextSize((size) => applyTextSize(size));
  return () => {
    stopFollowing();
    installTextSizeApplier(null);
  };
}
