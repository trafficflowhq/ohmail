import { resolveFocusPosition, type Editor } from "@tiptap/react";
import { historyIn } from "./quoted-history.js";

export function focusMountedEditor(editor: Editor): void {
  const { view, state } = editor;
  // A recipient or subject may already have taken focus while the editor was loading.
  const active = view.dom.ownerDocument.activeElement;
  if (active !== view.dom && view.dom.closest(".oh-composer")?.contains(active)) return;
  const history = historyIn(state.doc);
  const selection = resolveFocusPosition(
    state.doc,
    history === undefined ? "end" : Math.max(1, history.pos - 1),
  );
  if (selection && !state.selection.eq(selection)) view.dispatch(state.tr.setSelection(selection));
  // The focus command schedules another focus next frame, after a press can have opened To.
  view.focus();
}
