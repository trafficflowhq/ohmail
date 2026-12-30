import { Avatar, Sign } from "../../base/index.js";
import { SelectionMark } from "./SelectionCircle.js";
import type { RowProps } from "./Row.js";

/** The circle or circles, the sign of a section, and the check a pick turns it into. */
export function RowFace({
  people,
  peopleMore,
  peopleLabel,
  sign,
  entry,
  unread,
  tick,
  stream,
  picked,
}: RowProps) {
  const [lead, second] = people;
  const face = (
    <>
      {lead ? (
        <Avatar name={lead.name} address={lead.address} unread={unread && !tick && !stream} />
      ) : sign ? (
        <Sign icon={sign} unread={entry && unread} />
      ) : null}
      {peopleMore ? (
        <span className="oh-row-more" aria-hidden="true">
          {peopleMore}
        </span>
      ) : second ? (
        <Avatar name={second.name} address={second.address} size="xs" />
      ) : null}
    </>
  );
  const pair = second || peopleMore ? "" : undefined;
  const art = (
    <span
      className="oh-row-face-art"
      data-pair={pair}
      role={peopleLabel ? "img" : undefined}
      aria-label={peopleLabel}
      title={peopleLabel}
    >
      {face}
    </span>
  );
  return <span className="oh-row-face">{picked ? <SelectionMark /> : art}</span>;
}
