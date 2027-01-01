/**
 * THE TEXT AT THE READING LINE, and where a new layout put it. A letter's own words are the finest hold the reader has:
 * they stay on the line while the pictures above them load, and when the column turns or changes its width. They stand
 * in the letter's own frame, or on the page itself when the letter is plain text.
 */
import { cssRect, uiZoom } from "../geometry/index.js";

export interface ReadingText {
  readonly range: Range;
  /** How far under the column's top the text stood. */
  readonly offset: number;
}

const frameOf = (letter: HTMLElement) => letter.querySelector<HTMLIFrameElement>("iframe.mb-frame");
const hasCarets = (doc: Document): boolean => Boolean(doc.caretRangeFromPoint ?? doc.caretPositionFromPoint);

function caretRangeAt(doc: Document, x: number, y: number): Range | null {
  if (doc.caretRangeFromPoint) return doc.caretRangeFromPoint(x, y);
  const position = doc.caretPositionFromPoint?.(x, y);
  if (!position || position.offsetNode.nodeType !== Node.TEXT_NODE) return null;
  const range = doc.createRange();
  range.setStart(position.offsetNode, position.offset);
  range.collapse(true);
  return range;
}

/** The text at the reading line, or the first visible line below a picture; none while a loading frame has no page. */
export function textAt(
  letter: HTMLElement,
  scroller: HTMLElement,
  line: number,
  view: number,
): ReadingText | null {
  const frame = frameOf(letter);
  return frame ? frameTextAt(frame, scroller, line, view) : pageTextAt(letter, scroller, line, view);
}

function frameTextAt(
  frame: HTMLIFrameElement,
  scroller: HTMLElement,
  line: number,
  view: number,
): ReadingText | null {
  const doc = frame.contentDocument;
  const root = doc?.documentElement as HTMLElement | null | undefined;
  if (!doc || !root || !hasCarets(doc)) return null;
  // The frame document has its own viewport. Convert the outer boxes to the CSS pixels
  // used by the scroller and the frame document before finding the caret.
  const bounds = cssRect(frame);
  const offset = bounds.top - cssRect(scroller).top;
  const start = Math.max(0, line - offset);
  const x = Math.min(bounds.width, root.clientWidth) / 2;
  const end = Math.min(bounds.height, view - offset);
  let y = start;
  for (let probes = 0; probes < 12 && y < end; probes++) {
    const range = caretRangeAt(doc, x, y);
    const element = doc.elementFromPoint(x, y);
    if (range?.startContainer.nodeType === Node.TEXT_NODE) {
      const rect = range.getBoundingClientRect();
      // At the top edge of a cell, the caret can already find its text below the cell's padding.
      const inElement = y < rect.top && rect.top < end && element?.contains(range.startContainer);
      if (rect.height > 0 && y <= rect.bottom + 1 && (y >= rect.top - 1 || inElement)) {
        return { range, offset: offset + rect.top };
      }
    }
    const bottom = element?.getBoundingClientRect().bottom;
    // Jump past the element only while the next probe still fits inside the visible interval.
    y = bottom !== undefined && bottom > y && bottom + 1 < end ? bottom + 1 : y + 6;
  }
  return null;
}

/** Plain text, once its first lines are above the reading line: until then the letter's own top is the hold. */
function pageTextAt(
  letter: HTMLElement,
  scroller: HTMLElement,
  line: number,
  view: number,
): ReadingText | null {
  const doc = letter.ownerDocument;
  const body = letter.querySelector<HTMLElement>("[data-read-body]");
  if (!body || !hasCarets(doc)) return null;
  const bounds = cssRect(body);
  const top0 = cssRect(scroller).top;
  if (bounds.top - top0 >= line) return null;
  const zoom = uiZoom(doc);
  const x = (bounds.left + bounds.width / 2) * zoom;
  const end = Math.min(bounds.bottom - top0, view);
  for (let probes = 0, y = line; probes < 12 && y < end; probes++, y += 6) {
    const range = caretRangeAt(doc, x, (top0 + y) * zoom);
    if (range?.startContainer.nodeType !== Node.TEXT_NODE || !body.contains(range.startContainer)) continue;
    const rect = range.getBoundingClientRect();
    const top = rect.top / zoom - top0;
    if (rect.height > 0 && y >= top - 1 && y <= top + rect.height / zoom + 1) return { range, offset: top };
  }
  return null;
}

/** Where the text stands now, in the column's scroll coordinates; null once it left the letter. */
export function textLanding(
  scroller: HTMLElement,
  letter: HTMLElement,
  { range, offset }: ReadingText,
): { top: number; offset: number } | null {
  const frame = frameOf(letter);
  const top = frame ? frameTop(frame, range) : pageTop(letter, range);
  return top === null ? null : { top: top - cssRect(scroller).top + scroller.scrollTop, offset };
}

function frameTop(frame: HTMLIFrameElement, range: Range): number | null {
  const doc = frame.contentDocument;
  const held = doc && rangeInDocument(range, doc);
  const box = held && boxOf(held);
  return box ? cssRect(frame).top + box.top : null;
}

function pageTop(letter: HTMLElement, range: Range): number | null {
  if (!letter.contains(range.startContainer)) return null;
  const box = boxOf(range);
  return box ? box.top / uiZoom(letter.ownerDocument) : null;
}

/** The caret's box. WebKit gives it none where the line wraps exactly there: then the character after it has one. */
function boxOf(caret: Range): DOMRect | null {
  const box = caret.getBoundingClientRect();
  if (box.height > 0) return box;
  const { startContainer: text, startOffset: at } = caret;
  const beside = caret.cloneRange();
  beside.setStart(text, Math.max(0, at - 1));
  beside.setEnd(text, Math.min(text.nodeValue?.length ?? 0, at + 1));
  const boxes = [...(beside.getClientRects?.() ?? [])].filter((rect) => rect.height > 0);
  return boxes.at(-1) ?? null;
}

/** Embedded bytes can replace the frame document while the letter's text stays the same. */
function rangeInDocument(range: Range, doc: Document): Range | null {
  const source = range.startContainer;
  if (source.ownerDocument === doc) return source.isConnected ? range : null;
  const oldBody = source.ownerDocument?.body;
  if (!oldBody?.contains(source) || !doc.body) return null;
  const path: number[] = [];
  for (let node = source; node !== oldBody; node = node.parentNode!) {
    path.push(Array.from(node.parentNode!.childNodes).indexOf(node as ChildNode));
  }
  let node: Node | undefined = doc.body;
  while (node && path.length) node = node.childNodes[path.pop()!];
  if (node?.nodeType !== Node.TEXT_NODE || node.nodeValue !== source.nodeValue) return null;
  const replacement = doc.createRange();
  replacement.setStart(node, range.startOffset);
  replacement.collapse(true);
  return replacement;
}
