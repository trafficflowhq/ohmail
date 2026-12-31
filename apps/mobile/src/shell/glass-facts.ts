import { keyboardLift } from "../ui/keyboard-lift";
import type { PostureNative } from "../ui/posture/posture-native";
import { watchNativeFolds } from "../ui/posture/watch-folds";
import type { FoldReading, SafeInsets } from "./bridge-kinds";
import type { ShellNative } from "./shell-port";

function pageFolds(folds: FoldReading["folds"], top: number): FoldReading["folds"] {
  return top === 0 ? folds : folds.map((fold) =>
    fold.orientation === "horizontal" ? { ...fold, bounds: { ...fold.bounds, y: fold.bounds.y - top } } : fold,
  );
}

export function foldReading(native: PostureNative | null, top = 0): FoldReading {
  return { folds: pageFolds(native?.getFolds() ?? [], top), hasFold: native?.getHasFold() ?? false };
}

export function watchFolds(native: PostureNative | null, changed: (reading: FoldReading) => void, top = 0) {
  return watchNativeFolds(native, (folds, hasFold) => {
    changed({ folds: pageFolds(folds ?? [], top), hasFold });
  });
}

/** How many of the system's points one pixel of the page is: more than one on an iPhone with larger text. */
const pagePixel = (native: Pick<ShellNative, "pageZoom"> | null): number => native?.pageZoom?.() ?? 1;

/** The keyboard's height in the page's own pixels. */
export function pageKeyboardHeight(
  native: Pick<ShellNative, "pageZoom"> | null, platform: string, height: number, bottom: number,
): number {
  return platform === "android" ? keyboardLift(platform, height, bottom) : height / pagePixel(native);
}

/** The edges the page pads itself by, in its own pixels: the route pads the top (the status bar) natively. */
export function pageInsets(native: Pick<ShellNative, "pageZoom"> | null, i: SafeInsets): SafeInsets {
  const pixel = pagePixel(native);
  return { top: 0, right: i.right / pixel, bottom: i.bottom / pixel, left: i.left / pixel };
}
