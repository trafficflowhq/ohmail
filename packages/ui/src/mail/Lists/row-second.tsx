import { decodeHTMLStrict } from "entities/decode";
import type { RowProps } from "./Row.js";
import { Icon } from "../../icons/Icon.js";
import { RowPlaceFace } from "./row-place.js";
import { warningRoom } from "./row-warning-room.js";
import { breakable } from "./row-tick.js";
import { OwnRoom } from "./RowVerbs.js";
import { previewWords } from "./preview-words.js";

/** The warning about a sender, written out on a line of its own. */
export function RowWarning({ flag, twin }: { flag: NonNullable<RowProps["flag"]>; twin?: boolean }) {
  return (
    <span
      ref={twin ? undefined : warningRoom}
      className="oh-row-warning"
      aria-hidden={twin ? true : undefined}
    >
      <span className="oh-row-flag-sign" role="img" aria-label={flag.label}>
        <Icon name="warn" size={16} />
      </span>
      <span className="oh-row-warning-words">{flag.word}</span>
      {flag.short ? (
        <span className="oh-row-warning-words" data-short="" title={flag.word}>
          {flag.short}
        </span>
      ) : null}
    </span>
  );
}

/** A row's subject and preview, and the room held for its place or for its own button. */
export function RowSecond({
  subject,
  preview,
  messageId,
  previewWrap,
  squares,
  squaresBelow,
  entry,
  tick,
  place,
  ask,
  flag,
  own,
  id,
}: RowProps & { id?: string }) {
  const besidePreview = squaresBelow && squares;
  const warning = flag ? <RowWarning key={place?.word} flag={flag} /> : null;
  const words = preview && !ask ? previewWords(messageId ? decodeHTMLStrict(preview) : preview) : "";
  const snippet = ask ? (
    <span className="oh-row-preview oh-row-ask">
      <span className="oh-row-ask-what">{ask.what}</span>
      {ask.due ? (
        <span className="oh-row-ask-due">
          <i className="oh-row-ask-sep">· </i>
          <b className="oh-row-ask-date">{ask.due}</b>
        </span>
      ) : null}
    </span>
  ) : preview && !warning ? (
    <span className="oh-row-preview" data-wrap={previewWrap ? "" : undefined}>
      {entry && subject ? <i className="oh-row-sep">· </i> : null}
      {tick ? breakable(preview) : words}
    </span>
  ) : null;
  return (
    <span
      className="oh-row-second"
      id={id}
      data-place={place ? "" : undefined}
      data-ask={ask ? "" : undefined}
    >
      {warning}
      {subject === "" ? null : <span className="oh-row-subject">{subject}</span>}
      {besidePreview ? (
        <span className="oh-row-thread-preview">
          {squares}
          {snippet}
        </span>
      ) : (
        <>
          {(preview || ask) && subject !== "" ? <> </> : null}
          {snippet}
        </>
      )}
      {place ? <RowPlaceFace place={place} room /> : null}
      {own ? <OwnRoom own={own} /> : null}
    </span>
  );
}
