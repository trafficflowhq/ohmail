/** Measure the translated controls so the row can make room on hover or focus.
 * The content box excludes the fade and the inset at the end of the row. */
export function reserveActions(actions: HTMLElement | null) {
  const slot = actions?.closest<HTMLElement>(".oh-row-slot");
  if (!slot || !actions || typeof ResizeObserver !== "function") return;
  const observer = new ResizeObserver(([entry]) => {
    if (entry) slot.style.setProperty("--oh-row-actions", `${Math.ceil(entry.contentRect.width)}px`);
  });
  observer.observe(actions);
  return () => {
    observer.disconnect();
    slot.style.removeProperty("--oh-row-actions");
  };
}
