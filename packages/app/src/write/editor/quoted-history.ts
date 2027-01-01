import { Mark, Node, getHTMLFromFragment, getTextBetween, type Editor } from "@tiptap/react";
import { closeHistory, isHistoryTransaction } from "@tiptap/pm/history";
import { Fragment, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model";
import { Plugin, Selection, type Transaction } from "@tiptap/pm/state";
import { Mapping } from "@tiptap/pm/transform";
import {
  escapeAsParagraphs,
  QUOTED_HISTORY_ATTRIBUTE,
  QUOTED_SOURCE_ATTRIBUTE,
  type RichValue,
} from "@ohmail/app-logic/writing/rich-text";
import type { QuotedMessage } from "../text/history-ports.js";

const NAME = "quotedHistory";
const RESTORE_QUOTED_SOURCE = "restoreQuotedSource";

/** Only text loaded from a message carries its id. Inserted text remains the author's. */
const QuotedSource = Mark.create({
  name: "quotedSource",
  inclusive: false,
  addAttributes: () => ({
    message: {
      parseHTML: (el: HTMLElement) => el.getAttribute(QUOTED_SOURCE_ATTRIBUTE),
      renderHTML: ({ message }) => ({ [QUOTED_SOURCE_ATTRIBUTE]: message }),
    },
  }),
  parseHTML: () => [{ tag: `span[${QUOTED_SOURCE_ATTRIBUTE}]` }],
  renderHTML: ({ HTMLAttributes }) => ["span", HTMLAttributes, 0],
  addProseMirrorPlugins() {
    const type = this.type;
    return [
      new Plugin({
        appendTransaction(transactions, _old, state) {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          const mapping = new Mapping();
          const changes: Array<{ step: number; from: number; to: number }> = [];
          for (const tr of transactions) {
            const imported =
              tr.getMeta("preventUpdate") || tr.getMeta(RESTORE_QUOTED_SOURCE) || isHistoryTransaction(tr);
            for (const map of tr.mapping.maps) {
              mapping.appendMap(map);
              if (!imported)
                map.forEach((_oldFrom, _oldTo, from, to) => {
                  if (to > from) changes.push({ step: mapping.maps.length, from, to });
                });
            }
          }
          const tr = state.tr;
          for (const { step, from, to } of changes) {
            const later = mapping.slice(step);
            const start = later.map(from, 1);
            const end = later.map(to, -1);
            if (end > start) tr.removeMark(start, end, type);
          }
          return tr.docChanged ? tr : null;
        },
      }),
    ];
  },
});

export const QuotedHistory = Node.create({
  name: NAME,
  group: "block",
  content: "block*",
  isolating: true,
  addExtensions: () => [QuotedSource],
  parseHTML: () => [{ tag: `blockquote[${QUOTED_HISTORY_ATTRIBUTE}="edited"]`, priority: 60 }],
  renderHTML: () => ["blockquote", { [QUOTED_HISTORY_ATTRIBUTE]: "edited" }, 0],
});

/** A web address in a quote is not linked: that would be an edit, and an edited quote joins the person's text. */
const LEFT_AS_WRITTEN = "preventAutolink";

/** Loading a quote opens it in the editor without changing the draft or its Undo history. */
export function appendHistory(editor: Editor, node: ProseMirrorNode): void {
  const tr = editor.state.tr;
  editor.view.dispatch(
    tr
      .insert(tr.doc.content.size, node)
      .setMeta(LEFT_AS_WRITTEN, true)
      .setMeta("addToHistory", false)
      .setMeta("preventUpdate", true),
  );
}

export function resetHistory(editor: Editor, node: ProseMirrorNode): void {
  const { state } = editor;
  const history = historyIn(state.doc);
  if (history?.node.eq(node)) return;
  const pos = history?.pos ?? state.doc.content.size;
  const tr = closeHistory(state.tr.replaceWith(pos, pos + (history?.node.nodeSize ?? 0), node))
    .setMeta(LEFT_AS_WRITTEN, true)
    .setMeta(RESTORE_QUOTED_SOURCE, true);
  focusHistory(editor, tr, pos);
}

export function focusHistory(editor: Editor, tr: Transaction, pos: number): void {
  const { view } = editor;
  const selection = Selection.near(tr.doc.resolve(pos + 1));
  view.dispatch(tr.setSelection(selection));
  editor.commands.focus(null, { scrollIntoView: false });
  // The quote and the focus must both be in place before measuring the caret.
  view.dom.ownerDocument.defaultView?.requestAnimationFrame(() => {
    if (!editor.isDestroyed && view.hasFocus() && view.state.selection.eq(selection)) {
      editor.commands.scrollIntoView();
    }
  });
}

export function originalHistory(
  schema: Schema,
  messages: readonly (QuotedMessage | string)[],
): ProseMirrorNode {
  const quotes = messages.map((message) => {
    const marks =
      typeof message === "string" ? undefined : [schema.marks.quotedSource!.create({ message: message.id })];
    const lines = (typeof message === "string" ? message : message.text)
      .split("\n")
      .flatMap((line, index) => [
        ...(index > 0 ? [schema.nodes.hardBreak!.create()] : []),
        ...(line.length > 0 ? [schema.text(line, marks)] : []),
      ]);
    return schema.nodes.blockquote!.create(null, schema.nodes.paragraph!.create(null, lines));
  });
  return schema.nodes[NAME]!.create(null, quotes);
}

export function historyIn(doc: ProseMirrorNode) {
  let found: { node: ProseMirrorNode; pos: number } | undefined;
  doc.forEach((node, pos) => {
    if (node.type.name === NAME) found = { node, pos };
  });
  return found;
}

/** What the editor holds, for the saved and the sent body. `edited`: it was opened on a quote already edited. */
export function readEditorValue(
  editor: Editor,
  original: ProseMirrorNode | null,
  visible: boolean,
  before: ProseMirrorNode,
  edited: boolean,
): RichValue {
  // Selecting all while the history is folded selects the written note.
  if (!visible && historyIn(editor.state.doc) === undefined) {
    const folded = historyIn(before);
    if (folded !== undefined) appendHistory(editor, folded.node);
  }
  return historyValue(editor.state.doc, original, edited);
}

/** Only an edit takes the history into the saved and sent body. */
function historyValue(doc: ProseMirrorNode, original: ProseMirrorNode | null, edited: boolean): RichValue {
  const history = historyIn(doc);
  let body = doc;
  if (history !== undefined && original !== null && history.node.eq(original)) {
    body = doc.copy(
      doc.content.cut(0, history.pos).append(doc.content.cut(history.pos + history.node.nodeSize)),
    );
  } else if (history === undefined && (original !== null || edited)) {
    body = doc.copy(doc.content.append(Fragment.from(doc.type.schema.nodes[NAME]!.create())));
  }
  const dividerOnly =
    body.childCount === 2 &&
    body.firstChild?.type.name === "horizontalRule" &&
    body.lastChild?.type.name === "paragraph" &&
    body.lastChild.content.size === 0;
  const text = dividerOnly
    ? "--------"
    : getTextBetween(
        body,
        { from: 0, to: body.content.size },
        {
          blockSeparator: "\n\n",
          textSerializers: { hardBreak: () => "\n", horizontalRule: () => "--------" },
        },
      );
  const markup =
    body.childCount === 0 ||
    (body.childCount === 1 &&
      body.firstChild?.type.name === "paragraph" &&
      body.firstChild.content.size === 0)
      ? ""
      : getHTMLFromFragment(body.content, doc.type.schema);
  return { text, html: markup === escapeAsParagraphs(text) ? "" : markup };
}
