import { decodeHTMLStrict } from "entities/decode";
import type { RowProps } from "./Row.js";
import { RowPlaceFace } from "./row-place.js";
import { breakable } from "./row-tick.js";
import { OwnRoom } from "./RowVerbs.js";
import { previewWords } from "./preview-words.js";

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
  own,
  id,
}: RowProps & { id?: string }) {
  const besidePreview = squaresBelow && squares;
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
  ) : preview ? (
    <span className="oh-row-preview" data-wrap={previewWrap ? "" : undefined}>
      {entry && subject ? <i className="oh-row-sep">· </i> : null}
      {tick ? breakable(words) : words}
    </span>
  ) : null;
  return (
    <span
      className="oh-row-second"
      id={id}
      data-place={place ? "" : undefined}
      data-ask={ask ? "" : undefined}
    >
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
