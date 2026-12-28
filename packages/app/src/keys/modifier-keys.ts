/** The bare modifier and lock keys: pressing one is not a move away from what it was held over. */
export const MODIFIER_KEYS: ReadonlySet<string> = new Set([
  "Shift",
  "Control",
  "Alt",
  "Meta",
  "AltGraph",
  "CapsLock",
  "NumLock",
  "ScrollLock",
  "Fn",
  "FnLock",
  "Hyper",
  "Super",
  "Symbol",
  "SymbolLock",
]);

/** Keys that always leave the place standing: the bare modifier and lock keys, plus the browser's ZoomIn, ZoomOut and volume keys. */
const ALWAYS_KEEPING_KEYS: ReadonlySet<string> = new Set([
  ...MODIFIER_KEYS,
  "ZoomIn",
  "ZoomOut",
  "AudioVolumeUp",
  "AudioVolumeDown",
  "AudioVolumeMute",
]);

/** The browser's zoom keys: with Ctrl or Meta the page zooms, so the place stays. */
const ZOOM_KEYS: ReadonlySet<string> = new Set(["+", "=", "-", "0"]);

/** A key that leaves the place standing: a modifier, lock, dedicated zoom or volume key, or a zoom chord (Ctrl or Meta, Alt excluded). */
export function keepsPositionKey(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">): boolean {
  if (ALWAYS_KEEPING_KEYS.has(e.key)) return true;
  return (e.ctrlKey || e.metaKey) && !e.altKey && ZOOM_KEYS.has(e.key);
}
