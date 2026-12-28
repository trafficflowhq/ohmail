/**
 * Keeps the marked row of a list box in sight; the list moves by no more than it must.
 */
export function revealMarked(box: HTMLElement | null): void {
  const row = box?.querySelector<HTMLElement>('[aria-selected="true"]');
  if (!box || !row) return;
  revealRowOffset(box, row.offsetTop - box.scrollTop, row.offsetHeight);
}

/**
 * Moves the pane by no more than it must to bring a row of this height in sight at this top.
 * A row taller than the pane always aligns to its top; nearest-edge would alternate.
 */
export function revealRowOffset(pane: HTMLElement, top: number, height: number): void {
  if (height > pane.clientHeight) pane.scrollTop += top;
  else if (top < 0) pane.scrollTop += top;
  else if (top + height > pane.clientHeight) pane.scrollTop += top + height - pane.clientHeight;
}
