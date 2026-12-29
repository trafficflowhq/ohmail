/** Window signals that mark a changed view: a resize, a cached page returned, and a parked tab made visible. */
export function watchViewport(win: Window, refresh: () => void): () => void {
  const restored = (event: PageTransitionEvent): void => {
    if (event.persisted) refresh();
  };
  const doc = win.document;
  const seen = (): void => {
    if (doc?.visibilityState === "visible") refresh();
  };
  win.addEventListener("resize", refresh);
  win.addEventListener("pageshow", restored);
  doc?.addEventListener("visibilitychange", seen);
  return () => {
    win.removeEventListener("resize", refresh);
    win.removeEventListener("pageshow", restored);
    doc?.removeEventListener("visibilitychange", seen);
  };
}
