import type { MessageHeadProps } from "./MessageHead.js";
import { useDescriptionWords } from "../../base/DescriptionWords.js";
import { preventRepeatedEnter } from "../../base/Overlays/composing-key.js";

/** Drops only the comma right before a final clock, so a title that repeats the name reads equal to it. */
const spoken = (text: string) => text.replace(/,(?= \d{2}:\d{2}$)/, "");

export function HeadStamp({ stamp, staticMetadata }: Pick<MessageHeadProps, "stamp" | "staticMetadata">) {
  const said = useDescriptionWords(spoken(stamp.title) === spoken(stamp.when) ? undefined : stamp.title);
  const when = (
    <time className="oh-messagehead-when" dateTime={stamp.at}>
      {stamp.when}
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
