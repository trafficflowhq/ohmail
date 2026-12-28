// The opener is gone and focus fell to the page body: give focus back to a safe nearby element.
export function returnToCalendar(opened: HTMLElement, safe: HTMLElement): void {
  const owner = opened.ownerDocument;
  queueMicrotask(() => {
    if (!opened.isConnected && safe.isConnected && owner.activeElement === owner.body)
      safe.focus({ preventScroll: true });
  });
}
