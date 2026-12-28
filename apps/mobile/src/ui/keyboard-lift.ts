/**
 * HOW FAR A SHEET RISES FOR THE KEYBOARD. iOS lifts a sheet through `KeyboardAvoidingView`'s
 * padding; on Android that view does nothing inside a `Modal` drawn edge to edge, so a reply typed
 * on a foldable's cover sat under the keyboard with nothing of it visible. There the sheet pads its
 * foot by the keyboard's reported height. Android reports that height above the navigation
 * bar, so callers that draw behind the bar also supply the bottom safe inset.
 */
import { useEffect, useState } from "react";
import { Keyboard, Platform } from "react-native";

/** A composer drawn behind the navigation bar includes that inset in its Android lift. */
export function keyboardLift(platform: string, keyboardHeight: number, bottomInset = 0): number {
  return platform === "android" && keyboardHeight > 0 ? keyboardHeight + bottomInset : 0;
}

/**
 * One watch over the keyboard's height, stopped by the returned call. On iOS the frame change is
 * watched too, so a turn that lifts the keyboard to a new height without a hide still reports; on
 * Android only the show and the hide arrive. While hidden, a frame of the old height is ignored.
 */
export function watchKeyboardHeight(change: (height: number) => void, early = false): () => void {
  const ios = Platform.OS === "ios";
  const will = ios && early;
  const initial = Keyboard.metrics?.()?.height ?? 0;
  let visible = initial > 0;
  if (visible || early) change(initial);
  const shown = Keyboard.addListener(will ? "keyboardWillShow" : "keyboardDidShow", (e) => {
    visible = true;
    change(e.endCoordinates.height);
  });
  const hidden = Keyboard.addListener(will ? "keyboardWillHide" : "keyboardDidHide", () => {
    visible = false;
    change(0);
  });
  const frame = ios ? Keyboard.addListener(will ? "keyboardWillChangeFrame" : "keyboardDidChangeFrame", (e) => {
    if (visible) change(e.endCoordinates.height);
  }) : null;
  return () => { shown.remove(); hidden.remove(); frame?.remove(); };
}

export function useKeyboardHeight(enabled = true): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (!enabled) return undefined;
    return watchKeyboardHeight(setHeight, true);
  }, [enabled]);
  return enabled ? height : 0;
}

export function useKeyboardLift(): number {
  return keyboardLift(Platform.OS, useKeyboardHeight(Platform.OS === "android"));
}
