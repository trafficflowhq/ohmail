import type { Editor } from "@tiptap/react";
import { closeHistory } from "@tiptap/pm/history";
import type { RichValue } from "@ohmail/app-logic/writing/rich-text";

/** Plain words at the caret: one run per line with a break between, so a one-line insert takes the caret's marks. */
function inlineOf(text: string): { type: string; text?: string }[] {
  return text
    .split("\n")
    .flatMap((line, at) => [
      ...(at > 0 ? [{ type: "hardBreak" }] : []),
      ...(line === "" ? [] : [{ type: "text", text: line }]),
    ]);
}

export function insertAtCaret(editor: Editor, text: RichValue, separateHistory: boolean): void {
  const inserted = editor
    .chain()
    .focus(null, { scrollIntoView: false })
    .command(({ tr }) => {
      if (separateHistory) closeHistory(tr);
      return true;
    })
    .insertContent(text.html !== "" ? text.html : inlineOf(text.text))
    .run();
  if (separateHistory && inserted) editor.view.dispatch(closeHistory(editor.state.tr));
}
