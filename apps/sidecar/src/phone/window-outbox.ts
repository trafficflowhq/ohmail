/**
 * THE DESKTOP WINDOW'S OUTBOX FILE, NOT IN THIS BUILD — substituted for `../window-outbox.js`. It keeps a
 * window's queued changes in a file on the computer; a phone's outbox lives in its own store, so its
 * composition builds no such door (`COMPOSITION_WINDOW_OUTBOX`). The route's name stays, because the
 * request door compares it; the rest is unreachable and refuses by name.
 */
export const WINDOW_OUTBOX_ROUTE = "/local/window/outbox";

const refuse = (what: string) => (): never => {
  throw new Error(`a phone keeps no window outbox: ${what}() was called`);
};

export const adoptLegacyWindowOutbox = refuse("adoptLegacyWindowOutbox");
export const createWindowOutbox = refuse("createWindowOutbox");
export const windowOutboxOwnerKey = refuse("windowOutboxOwnerKey");
