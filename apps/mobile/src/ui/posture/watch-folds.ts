import type { FoldFeature } from "./derive";
import type { PostureNative } from "./posture-native";

/**
 * One watch of the native fold API: subscribe first, then publish the snapshot. A reading that
 * lands between the read and the subscription would be lost, and a hinge acquired at
 * registration — a phone unfolding while a sheet mounts — never emits a second event. Every later
 * event publishes with the `getHasFold()` at the moment it lands. Absent module: null and false.
 */
export function watchNativeFolds(
  native: PostureNative | null,
  changed: (folds: FoldFeature[] | null, hasFold: boolean) => void,
): () => void {
  if (native === null) {
    changed(null, false);
    return () => {};
  }
  const subscription = native.addListener?.("onFoldsChanged", ({ folds }) => {
    changed(folds, native.getHasFold());
  });
  changed(native.getFolds(), native.getHasFold());
  return () => subscription?.remove();
}