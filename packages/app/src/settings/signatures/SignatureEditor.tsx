import { useState } from "react";
import { ComposerEditor } from "@ohmail/ui/mail";
import type { EditorHandle, WriteEditor } from "../../write/ports.js";
import { useMarks } from "../../write/text/Marks.js";
import type { SignatureEditorProps } from "./model.js";

/** Edit the signature with the same rich text and formatting controls as Write. */
export function SignatureEditor({
  editor: Editor,
  tools,
  ...props
}: SignatureEditorProps & { readonly editor: WriteEditor }) {
  const [handle, setHandle] = useState<EditorHandle | null>(null);
  const marks = useMarks(tools ? handle : null, props.editable);
  return (
    <>
      <ComposerEditor
        signature
        marks={marks.strip}
        placeholder={props.value.text || props.value.html ? undefined : props.placeholder}
      >
        <Editor {...props} focusAtMount={false} onHandle={setHandle} />
      </ComposerEditor>
      {marks.card}
    </>
  );
}
