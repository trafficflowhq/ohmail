import { NodeRange } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { findWrapping, liftTarget } from "@tiptap/pm/transform";

function splitListAt(tr: Transaction, list: NodeRange["parent"], position: number, index: number) {
  const { type, attrs } = list;
  const after =
    type.name === "orderedList"
      ? [{ type, attrs: { ...attrs, start: Number(attrs.start) + index } }]
      : undefined;
  tr.split(position, 1, after);
}

export function toggleListItemQuote(tr: Transaction, selection: NodeRange): boolean {
  const { start, end, startIndex, endIndex, depth, parent: list } = selection;
  const firstStep = tr.mapping.maps.length;
  // Isolate the touched items as a list of their own, leaving the surrounding items in order.
  if (endIndex < list.childCount) splitListAt(tr, list, end, endIndex);
  if (startIndex > 0) splitListAt(tr, list, start, startIndex);
  const map = tr.mapping.slice(firstStep);
  const left = tr.doc.resolve(map.map(start, 1));
  const right = tr.doc.resolve(map.map(end, -1));
  const range = new NodeRange(left, right, depth - 1);
  if (range.parent.type.name === "blockquote") {
    const target = liftTarget(range);
    if (target === null) return false;
    tr.lift(range, target);
  } else {
    const wrapping = findWrapping(range, tr.doc.type.schema.nodes.blockquote!);
    if (wrapping === null) return false;
    tr.wrap(range, wrapping);
  }
  return true;
}
