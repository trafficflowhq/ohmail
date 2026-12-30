const page = (): Document | undefined => (globalThis as { document?: Document }).document;

/**
 * THE PAGE GOES OUT OF SIGHT: another tab, another app, a swipe, a close. On a phone it is the last moment a page is
 * promised, so words that wait for a pause are written then.
 */
export function onPageLeft(leave: () => void): () => void {
  const shown = page();
  const hidden = (): void => {
    if (shown?.visibilityState === "hidden") leave();
  };
  shown?.addEventListener("visibilitychange", hidden);
  return () => shown?.removeEventListener("visibilitychange", hidden);
}
