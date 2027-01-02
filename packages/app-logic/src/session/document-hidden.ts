/** The window's document; `null` where there is none (a server render, a test environment without one). */
export const windowDocument = (): Document | null => (typeof document === "undefined" ? null : document);

/**
 * Is nobody looking? — the one guard every standing poll asks.
 *
 * Three polls ask it: the mailbox facts (`MailStateProvider`), the desktop's freshness read and
 * the build watch. They spelled it three ways and two of them did not spell it at all, so a
 * hidden window went on asking. `false` where there is no document — a server render, a test
 * environment without one — because a poll that cannot see a window must keep working.
 */
export function documentHidden(): boolean {
  return windowDocument()?.visibilityState === "hidden";
}

/**
 * Refresh when the person looks again: a window focus or a visibilitychange only counts while the
 * page is not hidden. A sleeping tab whose network changed while hidden gets its reading only from
 * the real online/offline events; the dispose takes the listeners off again.
 */
export function watchVisibleReturn(refresh: () => void): () => void {
  if (typeof globalThis.addEventListener !== "function") return () => {};
  const shown = () => {
    if (!documentHidden()) refresh();
  };
  globalThis.addEventListener("focus", shown);
  globalThis.addEventListener("visibilitychange", shown);
  return () => {
    globalThis.removeEventListener("focus", shown);
    globalThis.removeEventListener("visibilitychange", shown);
  };
}

/**
 * Is the person looking at THIS window? A window behind another one is still "visible"; only the one in front has the
 * focus. For what is said once and then counts as seen.
 */
export function windowLookedAt(): boolean {
  return !documentHidden() && (windowDocument()?.hasFocus() ?? true);
}
