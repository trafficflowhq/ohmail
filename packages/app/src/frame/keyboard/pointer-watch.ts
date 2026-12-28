/** Subscribes to a media query's change event, falling back to the legacy listener API. */
export function watchPointer(query: MediaQueryList, change: () => void): () => void {
  if (typeof query.addEventListener === "function") {
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }
  query.addListener?.(change);
  return () => query.removeListener?.(change);
}
