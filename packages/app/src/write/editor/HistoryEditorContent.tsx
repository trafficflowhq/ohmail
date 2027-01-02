import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { EditorContent, type Editor } from "@tiptap/react";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { useAfterComposerTextTarget } from "@ohmail/ui/mail";
import type { QuotedHistoryControl } from "../text/history-ports.js";
import { useVisibleCaret } from "./use-visible-caret.js";
import { appendHistory, focusHistory, historyIn, originalHistory, resetHistory } from "./quoted-history.js";
import "./prosemirror.css";
import "./history-style.css";

function AfterComposerText({ children }: { children: ReactNode }) {
  const target = useAfterComposerTextTarget();
  return target === undefined ? children : target ? createPortal(children, target) : null;
}

function useHistoryMode(
  editor: Editor | null,
  messageId: string | undefined,
  historyVisible: RefObject<boolean>,
) {
  const [mode, setMode] = useState<"collapsed" | "preview" | "edit">("collapsed");
  // Older drafts can carry other letters in an edited quote. Show them without rewriting the draft.
  useLayoutEffect(() => {
    if (!editor || !messageId) return;
    let previous: ProseMirrorNode | undefined;
    const reveal = () => {
      const quote = historyIn(editor.state.doc)?.node;
      if (quote === previous) return;
      previous = quote;
      if (!quote || historyVisible.current) return;
      let other = false;
      quote.descendants((node) => {
        if (node.marks.some((mark) => mark.type.name === "quotedSource" && mark.attrs.message !== messageId))
          other = true;
        return !other;
      });
      if (other) setMode("preview");
    };
    reveal();
    editor.on("transaction", reveal);
    return () => {
      editor.off("transaction", reveal);
    };
  }, [editor, messageId, historyVisible]);
  return [mode, setMode] as const;
}

export function HistoryEditorContent({
  editor,
  quotedHistory,
  editable,
  original,
  deleted,
  historyVisible,
}: {
  readonly editor: Editor | null;
  readonly quotedHistory: QuotedHistoryControl | undefined;
  readonly editable: boolean;
  readonly original: RefObject<ProseMirrorNode | null>;
  /** The quote was deleted whole: shown again it is empty, as it goes out; Reset brings the letter's back. */
  readonly deleted: () => boolean;
  readonly historyVisible: RefObject<boolean>;
}) {
  useVisibleCaret(editor);
  const [mode, setMode] = useHistoryMode(editor, quotedHistory?.messageId, historyVisible);
  const historyOpen = mode !== "collapsed";
  const [historyPending, setHistoryPending] = useState(false);
  const [historyFailed, setHistoryFailed] = useState(false);

  const owner = useRef<object | null>(null);
  useLayoutEffect(() => {
    owner.current = {};
    return () => {
      owner.current = null;
    };
  }, [editor]);

  async function loadOriginal() {
    if (!quotedHistory || !editor || editor.isDestroyed) return null;
    if (original.current !== null) return original.current;
    setHistoryPending(true);
    setHistoryFailed(false);
    const started = owner.current;
    try {
      const messages = await quotedHistory.load();
      if (!started || owner.current !== started || editor.isDestroyed) return null;
      if (messages.length === 0) {
        setHistoryFailed(true);
        return null;
      }
      return (original.current = originalHistory(editor.schema, messages));
    } catch {
      if (owner.current === started && !editor.isDestroyed) setHistoryFailed(true);
      return null;
    } finally {
      if (owner.current === started && !editor.isDestroyed) setHistoryPending(false);
    }
  }

  async function openHistory(edit: boolean) {
    if (!editor) return;
    if (historyOpen && !edit) {
      historyVisible.current = false;
      setMode("collapsed");
      editor.view.dispatch(editor.state.tr);
      return;
    }
    if (historyIn(editor.state.doc) === undefined) {
      const started = owner.current;
      const node = deleted() ? originalHistory(editor.schema, []) : await loadOriginal();
      if (owner.current !== started || node === null || editor.isDestroyed || !editor.isEditable) return;
      appendHistory(editor, node);
    }
    historyVisible.current = edit;
    setMode(edit ? "edit" : "preview");
    if (!edit) return;
    const { state } = editor;
    const history = historyIn(state.doc);
    if (history) focusHistory(editor, state.tr, history.pos);
  }

  async function restoreHistory() {
    const started = owner.current;
    const node = await loadOriginal();
    if (owner.current !== started || !editor || node === null || editor.isDestroyed || !editor.isEditable)
      return;
    resetHistory(editor, node);
  }

  return (
    <>
      <EditorContent editor={editor} className={historyOpen ? undefined : "write-history-folded"} />
      {quotedHistory && (
        <AfterComposerText>
          {/* The quoted history by its name, at the end of the line under the text; its own edit once it is shown. */}
          <button
            type="button"
            className="oh-control oh-composer-word"
            aria-expanded={historyOpen}
            disabled={!editable || historyPending}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void openHistory(false)}
          >
            {historyOpen ? quotedHistory.hide : quotedHistory.show}
          </button>
          {historyOpen ? (
            <button
              type="button"
              className="oh-control oh-composer-word"
              disabled={!editable || historyPending}
              onMouseDown={(event) => event.preventDefault()}
              onClick={mode === "edit" ? () => void restoreHistory() : () => void openHistory(true)}
            >
              {mode === "edit" ? quotedHistory.restore : quotedHistory.edit}
            </button>
          ) : null}
          {historyFailed && <span role="status">{quotedHistory.unavailable}</span>}
        </AfterComposerText>
      )}
    </>
  );
}
