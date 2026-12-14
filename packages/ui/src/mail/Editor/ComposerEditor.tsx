import { useLayoutEffect, useState, type ReactNode } from "react";
import { ComposerMarks, type ComposerMarksProps } from "./ComposerMarks.js";
import { AfterComposerTextSlot, AfterComposerTextTarget } from "./AfterComposerText.js";
import "./composer.css";

interface ComposerEditorProps {
  marks?: ComposerMarksProps;
  tabs?: ReactNode;
  children: ReactNode;
  afterText?: ReactNode;
  files?: ReactNode;
  /** The line under the text, over the foot: the signature's name. What the editor says of its text stands at its end. */
  meta?: ReactNode;
  scrollMeta?: boolean;
  footer?: ReactNode;
  placeholder?: string;
  preview?: string;
  signature?: boolean;
}

/** In a short window, let the signature and history scroll with the letter just as they do above a keyboard. */
function useShortLetter(withFiles: boolean) {
  const [short, setShort] = useState(false);
  useLayoutEffect(() => {
    if (!withFiles || typeof matchMedia !== "function") return;
    const query = matchMedia("(max-height: 540px)");
    const update = () => setShort(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, [withFiles]);
  return withFiles && short;
}

/** The formatting strip and actions frame the scrolling text, in a letter or in signature settings. */
export function ComposerEditor({
  marks,
  tabs,
  children,
  afterText,
  files,
  meta,
  scrollMeta,
  footer,
  placeholder,
  preview,
  signature,
}: ComposerEditorProps) {
  const shortLetter = useShortLetter(Boolean(files));
  // Hiding the keyboard can move the signature or history between containers just
  // as it takes focus. Keep that control mounted through the press.
  const [focusedPlacement, keepPlacement] = useState<boolean | null>(null);
  const scrollDetails = focusedPlacement ?? (scrollMeta || shortLetter);
  const metadata = (
    <div
      className="oh-composer-meta"
      onFocusCapture={() => keepPlacement(scrollDetails)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) keepPlacement(null);
      }}
    >
      {meta}
      <AfterComposerTextTarget />
    </div>
  );
  return (
    <div
      className="oh-composer-editor"
      data-signature={signature ? "" : undefined}
      data-short={shortLetter ? "" : undefined}
    >
      <AfterComposerTextSlot>
        {marks && <ComposerMarks {...marks} />}
        {tabs}
        <div className="oh-composer-scroll">
          <div className="oh-composer-text" data-preview={preview === undefined ? undefined : ""}>
            {preview !== undefined && <div className="oh-composer-preview">{preview}</div>}
            {placeholder && (
              <span className="oh-composer-placeholder" aria-hidden="true" data-words={placeholder} />
            )}
            {children}
          </div>
          {afterText}
          {scrollDetails ? metadata : null}
        </div>
        {files}
        {scrollDetails ? null : metadata}
        {footer}
      </AfterComposerTextSlot>
    </div>
  );
}
