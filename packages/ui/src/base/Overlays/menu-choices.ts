import { cssRect } from "../ui-zoom.js";
import { between, EDGE, type Edges, type placeMenu } from "./menu-place.js";

export function markMenuScroll(pane: HTMLElement): void {
  const style = getComputedStyle(pane.firstElementChild!);
  const before = Number.parseFloat(style.paddingTop) + 1;
  const after = Number.parseFloat(style.paddingBottom) + 1;
  pane.toggleAttribute("data-scroll-before", pane.scrollTop > before);
  pane.toggleAttribute("data-scroll-after", pane.scrollHeight - pane.clientHeight - pane.scrollTop > after);
}

function choiceWindow(content: HTMLElement, limit: number, selected: HTMLElement | undefined) {
  const viewport = cssRect(content);
  const scale = viewport.height / content.offsetHeight;
  const rows = [...content.querySelectorAll<HTMLElement>('[role^="menuitem"]')].flatMap((row) => {
    if (!row.offsetHeight) return [];
    const top = (cssRect(row).top - viewport.top) / scale;
    return [{ row, top, middle: top + row.offsetHeight / 2, bottom: top + row.offsetHeight }];
  });
  // A row centre makes the cut visible even when a group heading is next.
  const end = rows.filter(({ middle }) => middle <= limit).at(-1)?.middle ?? limit;
  const current = rows.findIndex(({ row }) => row === selected);
  const choice = rows[current];
  if (!choice || choice.bottom <= end) return { start: 0, end };

  // When the selection is lower down, keep it whole and show the cut at the top.
  const next = rows[current + 1]?.middle ?? content.offsetHeight;
  const lower = next - limit <= choice.top ? next : choice.bottom;
  const start =
    rows.find(({ middle }) => middle >= lower - limit && middle < choice.top)?.middle ??
    Math.max(0, lower - limit);
  return { start, end: lower };
}

export function fitMenuChoices(
  content: HTMLElement,
  room: Edges,
  placement: ReturnType<typeof placeMenu>,
  height: number,
  selected: HTMLElement | undefined,
): number {
  const limit = placement.maxHeight ?? height;
  if (content.offsetHeight <= limit) return 0;
  const { start, end } = choiceWindow(content, limit, selected);
  const fitted = end - start;
  if (placement.up)
    placement.top = between(EDGE, room.bottom - room.top - fitted - EDGE, placement.top + limit - fitted);
  placement.maxHeight = fitted;
  return start;
}

export function sizeMenuChoices(
  pane: HTMLElement,
  height: string,
  previousHeight: number,
  openingOffset?: number,
): number {
  pane.style.height = height;
  const visibleHeight = pane.clientHeight;
  if (openingOffset !== undefined) pane.scrollTop = openingOffset;
  else if (visibleHeight < previousHeight) {
    const focused = pane.ownerDocument.activeElement;
    if (focused instanceof HTMLElement && pane.contains(focused)) revealMenuRow(pane, focused);
  }
  markMenuScroll(pane);
  return visibleHeight;
}

export function revealMenuRow(pane: HTMLElement, row: HTMLElement): void {
  const viewport = cssRect(pane);
  const scale = viewport.height / pane.offsetHeight;
  if (!scale) return;
  const top = (cssRect(row).top - viewport.top) / scale - pane.clientTop;
  const bottom = top + row.offsetHeight;
  // A row taller than the pane always aligns to its top; nearest-edge would alternate.
  if (row.offsetHeight > pane.clientHeight) pane.scrollTop += top;
  else if (top < 0) pane.scrollTop += top;
  else if (bottom > pane.clientHeight) pane.scrollTop += bottom - pane.clientHeight;
}
