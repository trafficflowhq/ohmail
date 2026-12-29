// The opener is gone, is the page body, or cannot take focus: give focus back to a safe nearby element.
export function returnToCalendar(opened: HTMLElement, safe: HTMLElement): void {
  const owner = opened.ownerDocument;
  queueMicrotask(() => {
    const live = opened.isConnected && opened !== owner.body && !opened.matches(":disabled");
    if (!live && safe.isConnected && owner.activeElement === owner.body) safe.focus({ preventScroll: true });
  });
}
