import type { MessageHeadProps } from "./MessageHead.js";
import { useDescriptionWords } from "../../base/DescriptionWords.js";
import { preventRepeatedEnter } from "../../base/Overlays/composing-key.js";

/** Drops only the comma right before a final clock, so a title that repeats the name reads equal to it. */
const spoken = (text: string) => text.replace(/,(?= \d{2}:\d{2}$)/, "");

/** A day of another year: what stands before the year, and the year with its clock. */
const OTHER_YEAR = /^(.+) (\d{4} \d{2}:\d{2})$/;

/** What the head's layout goes by: a note beside the day, the preview, a day that names its year. */
export const headMarks = ({
  note,
  preview,
  stamp,
}: Pick<MessageHeadProps, "note" | "preview" | "stamp">) => ({
  "data-noted": note ? "" : undefined,
  "data-preview": preview ? "" : undefined,
  "data-other-year": !stamp.full && OTHER_YEAR.test(stamp.when) ? "" : undefined,
});

/** Short of room such a day breaks before its year and nowhere else. */
function printed({ when, full }: MessageHeadProps["stamp"]) {
  const parts = full ? null : OTHER_YEAR.exec(when);
  if (!parts) return when;
  return (
    <>
      <span className="oh-messagehead-piece">{parts[1]}</span>{" "}
      <span className="oh-messagehead-piece">{parts[2]}</span>
    </>
  );
}

export function HeadStamp({ stamp, staticMetadata }: Pick<MessageHeadProps, "stamp" | "staticMetadata">) {
  const said = useDescriptionWords(spoken(stamp.title) === spoken(stamp.when) ? undefined : stamp.title);
  const when = (
    <time className="oh-messagehead-when" dateTime={stamp.at}>
      {printed(stamp)}
    </time>
  );
  if (staticMetadata && !stamp.onPress) {
    return (
      <span className="oh-messagehead-stamp" data-print={stamp.title} title={stamp.title}>
        {when}
      </span>
    );
  }
  return (
    <>
      <button
        type="button"
        className="oh-control oh-messagehead-stamp"
        aria-pressed={stamp.full}
        data-print={stamp.title}
        {...said.attrs}
        data-tip={stamp.title}
        onKeyDown={preventRepeatedEnter}
        onClick={stamp.onPress}
      >
        {when}
      </button>
      {said.words}
    </>
  );
}
