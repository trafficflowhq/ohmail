/**
 * Keeps the marked row of a list box in sight; the list moves by no more than it must.
 */
export function revealMarked(box: HTMLElement | null): void {
  const row = box?.querySelector<HTMLElement>('[aria-selected="true"]');
  if (!box || !row) return;
  if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop;
  else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight)
    box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight;
}
