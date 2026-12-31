import { useState, type ClipboardEvent, type DragEvent, type ReactNode, type Ref } from "react";
import { Button } from "../../base/index.js";
import "./composer.css";
import { ComposerEditor } from "./ComposerEditor.js";
import { ComposerSignature, SignatureLine, type ComposerSignatureModel } from "./ComposerSignature.js";
import type { ComposerMarksProps } from "./ComposerMarks.js";

export interface ComposerProps {
  /**
   * The sheet's name for a screen reader: "Reply to Giulia Ferrari". Left out where the sheet around it already names
   * the letter (a new message in its own sheet): then it is no landmark of its own, and the letter is named once.
   */
  label?: string;
  /** A reply: one more sheet at the end of its conversation. */
  reply?: boolean;
  /** What happened to this draft, over its lines: a SendStatus. */
  status?: ReactNode;
  /** Who it goes from and to, and its subject: Recipients. */
  head: ReactNode;
  /** The editor's marks. Left out: the strip is not drawn. */
  marks?: ComposerMarksProps;
  /** The two texts once a draft has landed: DraftTabs. */
  tabs?: ReactNode;
  /** The text itself: the app's editor. */
  children: ReactNode;
  /**
   * The words that stand where the text's first line will stand. The app hands them while nothing is written; the
   * editor says its own placeholder to a screen reader, so these are drawn and not said.
   */
  placeholder?: string;
  /** The mailbox's signature under the text: written over where it stands, and the way to take it off. */
  signature?: ComposerSignatureModel;
  /** The files that came with a forward, under their heading: Files. */
  forwarded?: { heading: string; files: ReactNode };
  /** The files put on the letter: Files, each tile with its way off. */
  files?: ReactNode;
  /** One line over the foot: why it was not sent, why nothing was drafted, why a file was not attached. */
  note?: ReactNode;
  foot: {
    label: string;
    /** The clip: Attach. */
    attach?: ReactNode;
    /** Shows and hides the marks. `word` is what stands for it: "Aa". */
    format?: { label: string; word: string; pressed: boolean; onPress?: () => void };
    emoji?: {
      label: string;
      expanded?: boolean;
      onPress?: (anchor: HTMLElement) => void;
      /** Keyboard activation uses this handler when provided. */
      onKeyboardPress?: (anchor: HTMLElement) => void;
    };
    /** At the far end: DraftControl. */
    draft?: ReactNode;
    /** After everything, where no panel stands under the sheet (a short window, a phone): its own Send. */
    send?: ReactNode;
  };
  /**
   * At the foot of a reading column instead of in its order: the text starts at `--oh-dock-min` lines and grows to the
   * cap its column hands (`--oh-dock-cap`), then scrolls inside. The app measures the column and writes both.
   */
  docked?: boolean;
  onBlankPress?: () => void;
  /** Docked: the text takes the column but for a strip of the conversation (`--oh-dock-wide`). */
  expanded?: boolean;
  /** A new message alone in its column, the column a flex column: in mono its text fills the column down to the foot. */
  fill?: boolean;
  /** Above a system keyboard, the signature and quoted history scroll with the letter. */
  scrollMeta?: boolean;
  /** A draft is being written: the text is held and a line runs along the editor's top. */
  drafting?: boolean;
  /** Plain preview text while the draft purchase is in flight. */
  draftPreview?: string;
  /** It is on its way: the ink ring steps back. */
  going?: boolean;
  /** A file is held over the letter. Left out: the part sees it itself. */
  dropping?: boolean;
  /** Files were pasted onto or let go over the letter; the folders among them by name, for a browser hands one over as an empty file. */
  onFiles?: (files: File[], folders?: string[]) => void;
  /** A host can supply the files withheld from the normal File list. */
  heldDrop?: {
    readonly looksLikeDrag: (transfer: DataTransfer) => boolean;
    readonly matchesDrop: (transfer: DataTransfer) => boolean;
    readonly receive: () => void;
  };
  /** A modal has the controls while the editor is still drawn. */
  inert?: boolean;
  /** The sheet itself: where the app finds a field of the letter to hand the keys to, or brings the sheet into view. */
  ref?: Ref<HTMLElement>;
}

const carriesFiles = (e: DragEvent): boolean => [...e.dataTransfer.types].includes("Files");
const foldersOf = ({ items }: DataTransfer): string[] =>
  [...(items ?? [])].flatMap((item) => {
    const entry = item.kind === "file" ? item.webkitGetAsEntry?.() : null;
    return entry?.isDirectory ? [entry.name] : [];
  });

/**
 * Whether what was copied is words. Cells of a sheet or a passage of a document come with a picture of themselves as
 * a file beside them; a copied picture comes with markup that holds the picture alone.
 */
function copiedWords(clipboard: DataTransfer): boolean {
  const html = clipboard.getData("text/html");
  if (html === "") return false;
  const { body } = new DOMParser().parseFromString(html, "text/html");
  for (const el of body.querySelectorAll("style, script")) el.remove();
  return body.textContent?.trim() !== "";
}

/**
 * A letter being written: one sheet in the app's order, the editor a box inside it. The part is the
 * frame; the text is handed in. A file pasted onto or let go over the sheet is handed on.
 */
export function Composer(props: ComposerProps) {
  const {
    label,
    reply,
    status,
    head,
    marks,
    tabs,
    children,
    signature,
    forwarded,
    files,
    note,
    foot,
    onFiles,
    heldDrop,
  } = props;
  const [over, setOver] = useState(false);
  const canDrop = (e: DragEvent): boolean =>
    carriesFiles(e) || heldDrop?.looksLikeDrag(e.dataTransfer) === true;
  const fileEvents = onFiles
    ? {
        onPasteCapture: (e: ClipboardEvent<HTMLElement>) => {
          if (!e.currentTarget.contains(e.target as Node)) return;
          const files = e.clipboardData?.files;
          if (props.inert || !files?.length || copiedWords(e.clipboardData)) return;
          // A clipboard file is an attachment. Leave text and link pastes to the editor.
          e.preventDefault();
          onFiles([...files]);
        },
        onDragEnter: (e: DragEvent) => canDrop(e) && setOver(true),
        onDragOver: (e: DragEvent) => canDrop(e) && e.preventDefault(),
        onDragLeave: (e: DragEvent<HTMLElement>) =>
          e.currentTarget.contains(e.relatedTarget as Node | null) || setOver(false),
        onDrop: (e: DragEvent) => {
          const files = carriesFiles(e);
          if (!files && heldDrop?.matchesDrop(e.dataTransfer) !== true) return;
          e.preventDefault();
          setOver(false);
          if (!files) return heldDrop?.receive();
          const folders = foldersOf(e.dataTransfer);
          onFiles(
            [...e.dataTransfer.files].filter((file) => !folders.includes(file.name)),
            folders,
          );
        },
      }
    : {};
  const showDraftPreview = props.drafting && (props.draftPreview !== undefined || Boolean(props.placeholder));
  return (
    <section
      ref={props.ref}
      inert={props.inert}
      className="oh-composer"
      aria-label={label}
      aria-busy={props.drafting || undefined}
      data-reply={reply ? "" : undefined}
      data-docked={props.docked ? "" : undefined}
      data-expanded={props.docked && props.expanded ? "" : undefined}
      data-fill={props.fill ? "" : undefined}
      data-drafting={props.drafting ? "" : undefined}
      data-going={props.going ? "" : undefined}
      data-dropping={(props.dropping ?? over) ? "" : undefined}
      {...fileEvents}
    >
      <div className="oh-composer-envelope">
        {status}
        {head}
      </div>
      <ComposerEditor
        onBlankPress={props.onBlankPress}
        marks={marks}
        tabs={tabs}
        placeholder={props.placeholder}
        preview={showDraftPreview ? (props.draftPreview ?? "") : undefined}
        scrollMeta={props.scrollMeta}
        meta={signature?.fold ? <SignatureLine signature={signature} going={props.going} /> : undefined}
        afterText={
          signature && signature.fold?.open !== false ? (
            <ComposerSignature signature={signature} going={props.going} />
          ) : null
        }
        files={
          forwarded || files ? (
            <div className="oh-composer-files">
              {forwarded ? <h3 className="oh-text oh-composer-fileshead">{forwarded.heading}</h3> : null}
              {forwarded?.files}
              {files}
            </div>
          ) : null
        }
        footer={
          <>
            {note}
            <ComposerFoot foot={foot} />
          </>
        }
      >
        {children}
      </ComposerEditor>
    </section>
  );
}

function ComposerFoot({ foot }: { foot: ComposerProps["foot"] }) {
  const { emoji } = foot;
  return (
    <div
      className="oh-composer-foot"
      role="toolbar"
      aria-label={foot.label}
      onMouseDown={(e) => e.preventDefault()}
    >
      {foot.attach}
      {foot.attach && (foot.format || emoji) ? <i className="oh-composer-hair" aria-hidden="true" /> : null}
      {foot.format ? (
        <span className="oh-composer-format">
          <Button
            kind="quiet"
            size="s"
            label={foot.format.label}
            pressed={foot.format.pressed}
            onPress={foot.format.onPress}
          >
            {foot.format.word}
          </Button>
        </span>
      ) : null}
      {emoji ? (
        <span className="oh-composer-emoji">
          <Button
            kind="quiet"
            size="s"
            icon="msmile"
            label={emoji.label}
            opens="menu"
            expanded={emoji.expanded}
            onPress={(event) => {
              const press = event.detail === 0 ? (emoji.onKeyboardPress ?? emoji.onPress) : emoji.onPress;
              press?.(event.currentTarget);
            }}
          />
        </span>
      ) : null}
      {foot.draft}
      {foot.send ? <span className="oh-composer-send">{foot.send}</span> : null}
    </div>
  );
}
