import { keyboardLift } from "../ui/keyboard-lift";
import type { PostureNative } from "../ui/posture/posture-native";
import type { FoldReading } from "./bridge-kinds";

function pageFolds(folds: FoldReading["folds"], top: number): FoldReading["folds"] {
  return top === 0 ? folds : folds.map((fold) =>
    fold.orientation === "horizontal" ? { ...fold, bounds: { ...fold.bounds, y: fold.bounds.y - top } } : fold,
  );
}

export function foldReading(native: PostureNative | null, top = 0): FoldReading {
  return { folds: pageFolds(native?.getFolds() ?? [], top), hasFold: native?.getHasFold() ?? false };
}

export function watchFolds(native: PostureNative | null, changed: (reading: FoldReading) => void, top = 0) {
  const subscription = native?.addListener?.("onFoldsChanged", ({ folds }) => {
    changed({ folds: pageFolds(folds, top), hasFold: native.getHasFold() });
  });
  changed(foldReading(native, top));
  return () => subscription?.remove();
}

export function pageKeyboardHeight(platform: string, height: number, bottom: number): number {
  return platform === "android" ? keyboardLift(platform, height, bottom) : height;
}
