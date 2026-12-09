import type { ReactNode } from "react";
import { ComposerMarks, type ComposerMarksProps } from "./ComposerMarks.js";
import { AfterComposerTextSlot, AfterComposerTextTarget } from "./AfterComposerText.js";
import "./composer.css";

interface ComposerEditorProps {
  marks?: ComposerMarksProps;
  tabs?: ReactNode;
  children: ReactNode;
  afterText?: ReactNode;
  /** The line under the text, over the foot: the signature's name. What the editor says of its text stands at its end. */
  meta?: ReactNode;
  scrollMeta?: boolean;
  footer?: ReactNode;
  placeholder?: string;
  preview?: string;
  signature?: boolean;
}

/** The formatting strip and actions frame the scrolling text, in a letter or in signature settings. */
export function ComposerEditor({
  marks,
  tabs,
  children,
  afterText,
  meta,
  scrollMeta,
  footer,
  placeholder,
  preview,
  signature,
}: ComposerEditorProps) {
  const metadata = (
    <div className="oh-composer-meta">
      {meta}
      <AfterComposerTextTarget />
    </div>
  );
  return (
    <div className="oh-composer-editor" data-signature={signature ? "" : undefined}>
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
          {scrollMeta ? metadata : null}
        </div>
        {scrollMeta ? null : metadata}
        {footer}
      </AfterComposerTextSlot>
    </div>
  );
}
