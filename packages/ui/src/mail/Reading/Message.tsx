import { SwipeHeading, type RowSwipe } from "../Lists/row-swipe.js";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../../base/index.js";
import { useDescriptionWords } from "../../base/DescriptionWords.js";
import { useReturnKeys } from "./use-return-keys.js";
import "./message.css";

/** A letter of a stream, cut until it is opened. */
export interface MessageClip {
  /** Open: the letter whole, with the way to shut it again. Shut: cut after a few lines, what follows the text waiting. */
  open: boolean;
  /** Its control's word: "Expand", "Collapse", or "Read in full" where the press leaves for the letter. */
  word: string;
  /** The press leaves for the letter itself (one column): a way on, with no open state. */
  goes?: boolean;
  /** How the list opens this folded card from the keyboard. */
  description?: string;
  /** Only a snippet is available, so opening the message can still reveal more. */
  incomplete?: boolean;
  /** A body is arriving and the available preview is still provisional. */
  pending?: boolean;
  onPress?: () => void;
}

export interface MessageProps {
  /** A folded stream card can swipe its heading without capturing gestures on the letter. */
  headingSwipe?: { id: string; swipe: RowSwipe };
  /** The shared reader marks its cards so the host can keep their outer width stable. */
  readerCard?: boolean;
  /** Its head: who wrote it, to whom, when. */
  head: ReactNode;
  /** Not read yet: the sheet is tinted. */
  unread?: boolean;
  /** It came back unread a moment ago: the tint returns once. */
  back?: boolean;
  /** One line over the text, with its sign: why the letter is where it is. */
  line?: ReactNode;
  /** The message's own subject, where the column's head is out of sight or every message prints its own. */
  subject?: string;
  /** The subject carried for the print where no heading stands on screen. */
  printSubject?: string | undefined;
  compactSubject?: boolean;
  /** A receipt amount beside the folded subject, and below it when opened. */
  amount?: string;
  /** What stands between the subject and the text: an event found in the letter. */
  lead?: ReactNode;
  /** The letter: plain text as a string, or the body the app draws. */
  children: ReactNode;
  /** What follows the text: an invitation, its files. */
  after?: ReactNode;
  files?: ReactNode;
  /** The element's id, for a jump to this message. */
  id?: string;
  /** Position in a feed whose other articles can be mounted on demand. */
  position?: { at: number; total: number };
  /** In a stream: cut until it is opened. A letter that fits, with nothing waiting under it, is whole and has no control. */
  clip?: MessageClip;
  clipAction?: ReactNode;
}

/** One message of a conversation: a sheet of its own. */
export function Message({
  readerCard,
  headingSwipe,
  head,
  unread,
  back,
  line,
  subject,
  printSubject,
  compactSubject,
  amount,
  lead,
  children,
  after,
  files,
  id,
  position,
  clip,
  clipAction,
}: MessageProps) {
  const text = typeof children === "string" ? <div className="oh-message-body">{children}</div> : children;
  const cutId = useId();
  // A positioned article is named by its heading; a clip control by the same subject, so each says which letter it is.
  const subjectId = useId();
  const headingId = (position || clip) && subject?.trim() ? subjectId : undefined;
  const heading = subject ? (
    <h2
      id={headingId}
      className="oh-text oh-display oh-message-subject"
      data-compact={compactSubject ? "" : undefined}
    >
      {subject}
    </h2>
  ) : null;
  const amountLine = amount ? <p className="oh-text oh-display oh-message-amount">{amount}</p> : null;
  const shut = clip ? !clip.open : false;
  const waits = Boolean(lead || after || files || clip?.incomplete || clip?.pending);
  const [cut, fits] = useFits(
    shut,
    clip?.goes,
    clip?.pending ? "pending" : clip?.incomplete ? "partial" : "complete",
  );
  const words = useDescriptionWords(shut ? clip?.description : undefined);
  const showClip = clip && !(shut && fits && !waits);
  const { sheet, keepKeys } = useReturnKeys(showClip);
  return (
    <article
      className="oh-message"
      id={id}
      ref={sheet}
      aria-labelledby={position && subject?.trim() ? subjectId : undefined}
      {...words.attrs}
      aria-posinset={position?.at}
      aria-setsize={position?.total}
      data-unread={unread ? "" : undefined}
      data-back={back ? "" : undefined}
      data-reader-card={readerCard ? "" : undefined}
      data-print-subject={subject ? undefined : printSubject}
    >
      {headingSwipe ? <SwipeHeading {...headingSwipe}>{head}</SwipeHeading> : head}
      {line ? <p className="oh-text oh-message-line">{line}</p> : null}
      {amount ? (
        <div className="oh-message-heading" data-preview={shut ? "" : undefined}>
          {shut ? amountLine : null}
          {heading}
          {shut ? null : amountLine}
        </div>
      ) : (
        heading
      )}
      {shut ? null : lead}
      {clip ? (
        <div
          ref={cut}
          id={cutId}
          className="oh-message-clip"
          data-shut={shut ? "" : undefined}
          data-fits={fits ? "" : undefined}
          data-pending={clip.pending ? "" : undefined}
        >
          {text}
        </div>
      ) : (
        text
      )}
      {shut ? null : after}
      {shut ? null : files}
      {showClip || clipAction ? (
        <div className="oh-message-more" data-open={clip?.open ? "" : undefined}>
          {showClip ? (
            <Button
              ref={keepKeys}
              kind="two"
              size="s"
              mark={clip.goes ? "go" : "down"}
              expanded={clip.goes ? undefined : clip.open}
              controls={clip.goes ? undefined : cutId}
              describedBy={headingId}
              onPress={clip.onPress}
            >
              {clip.word}
            </Button>
          ) : null}
          {clipAction}
        </div>
      ) : null}
      {words.words}
    </article>
  );
}

/** Whether a cut text is whole in its box after all: measured when it is drawn and when its box changes. */
type FitPhase = "pending" | "partial" | "complete";

function useFits(shut: boolean, phone = false, phase: FitPhase = "complete") {
  const cut = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(false);
  useLayoutEffect(() => {
    const el = cut.current;
    if (!el || !shut) return;
    const port = phone ? el.closest<HTMLElement>("[data-reading-scroll]") : null;
    const paper = el.parentElement;
    const measure = () => {
      if (port && paper && port.clientHeight) {
        // Allow another heading like this one below the preview and its controls.
        const heading = el.offsetTop - (el.offsetParent === paper ? 0 : paper.offsetTop);
        const outside = paper.offsetHeight - el.offsetHeight;
        el.style.setProperty("--oh-message-preview-room", `${port.clientHeight - outside - heading}px`);
      }
      setFits(el.clientHeight > 0 && el.scrollHeight <= el.clientHeight + 2);
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    // The body inside can grow (a late picture) while the capped clip keeps its size.
    Array.from(el.children).forEach((child) => watch.observe(child));
    if (port && paper) {
      watch.observe(port);
      watch.observe(paper);
    }
    return () => watch.disconnect();
    // phase renews observation when the snippet is replaced by the loaded body.
  }, [shut, phone, phase]);
  return [cut, shut && fits] as const;
}
