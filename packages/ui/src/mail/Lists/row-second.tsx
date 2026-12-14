import type { RowProps } from "./Row.js";
import { RowPlaceFace } from "./row-place.js";
import { breakable } from "./row-tick.js";

/** A row's subject and preview, or the room held for its place. */
export function rowSecond(
  { subject, preview, previewWrap, squares, squaresBelow, entry, tick, place, senderLayout, ask }: RowProps,
  id?: string,
) {
  const besidePreview = squaresBelow && squares;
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
      {tick ? breakable(preview) : preview}
    </span>
  ) : null;
  return (
    <span
      className="oh-row-second"
      id={id}
      data-place={place && !senderLayout ? "" : undefined}
      data-ask={ask ? "" : undefined}
    >
      {subject === "" ? null : <span className="oh-row-subject">{subject}</span>}
      {!besidePreview && (preview || ask) && subject !== "" ? " " : null}
      {besidePreview ? (
        <span className="oh-row-thread-preview">
          {squares}
          {snippet}
        </span>
      ) : (
        snippet
      )}
      {place && !senderLayout ? <RowPlaceFace place={place} room /> : null}
    </span>
  );
}
