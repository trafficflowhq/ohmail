import { useLayoutEffect, useState, type ReactNode } from "react";
import { ComposerMarks, type ComposerMarksProps } from "./ComposerMarks.js";
import { AfterComposerTextSlot, AfterComposerTextTarget } from "./AfterComposerText.js";
import "./composer.css";

interface ComposerEditorProps {
  marks?: ComposerMarksProps;
  onBlankPress?: () => void;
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
  onBlankPress,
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
  const scrollDetails = scrollMeta || shortLetter;
  const metadata = (
    <div className="oh-composer-meta">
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
        <div
          className="oh-composer-scroll"
          onMouseDown={(event) => {
            if (!onBlankPress || event.button !== 0 || event.target !== event.currentTarget) return;
            event.preventDefault();
            onBlankPress();
          }}
        >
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
