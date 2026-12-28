import { keyboardLift } from "../ui/keyboard-lift";
import type { PostureNative } from "../ui/posture/posture-native";
import { watchNativeFolds } from "../ui/posture/watch-folds";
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
  return watchNativeFolds(native, (folds, hasFold) => {
    changed({ folds: pageFolds(folds ?? [], top), hasFold });
  });
}

export function pageKeyboardHeight(platform: string, height: number, bottom: number): number {
  return platform === "android" ? keyboardLift(platform, height, bottom) : height;
}
