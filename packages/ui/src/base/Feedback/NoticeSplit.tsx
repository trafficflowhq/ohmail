import { useId, useRef, useState } from "react";
import { Icon } from "../../icons/Icon.js";
import { useSaidOnArrival } from "../said-on-arrival.js";
import { useReplacementFocus } from "../use-replacement-focus.js";
import type { NoticeProps } from "./Notice.js";
import "./notice-split.css";

/** The two marks a press leaves, by the names of their moves: the outline, and the still one where nothing moves. */
const MARKS = ["oh-split-breathe", "oh-split-held"];

/**
 * A small card in two columns: at the left what is true and the quiet answer under it, at the right the one press,
 * round, with its sign alone and its words as the hint. While something runs a ring fills in the press's place.
 *
 * The press answers like a stamp (`notice-split.css`). Its outline stays for the notice it was pressed on: another
 * sentence or another sign is another notice, and an outline that has breathed long enough goes by itself.
 */
export function NoticeSplit({ place, title, icon, progressPercent, acts }: NoticeProps) {
  const held = useSaidOnArrival(true) ? true : undefined;
  const titleId = useId();
  const answers = acts ?? [];
  const main = answers.find((act) => act.kind !== "quiet");
  const quiet = answers.find((act) => act.kind === "quiet");
  const notice = `${icon ?? ""} ${title}`;
  const [stamped, setStamped] = useState<string | null>(null);
  /* The press goes when a hold begins or the download starts. The keys that stood on it stay in the notice: on the
     quiet answer, or on the notice itself. */
  const card = useRef<HTMLDivElement | null>(null);
  const take = useReplacementFocus(
    card,
    (host) => host.querySelector<HTMLElement>("button:not(:disabled):not([aria-disabled=true])") ?? host,
  );
  return (
    <div
      ref={card}
      className="oh-split"
      role="status"
      aria-labelledby={held ? undefined : titleId}
      data-place={place}
      tabIndex={-1}
      onFocus={take.onFocus}
      onBlur={take.onBlur}
    >
      <span className="oh-split-say">
        <b className="oh-split-title" id={titleId} aria-hidden={held}>
          {title}
        </b>
        {quiet ? (
          <button
            type="button"
            className="oh-control oh-split-quiet"
            onClick={quiet.busy ? undefined : quiet.onPress}
            aria-busy={quiet.busy || undefined}
            aria-disabled={quiet.busy || undefined}
            disabled={quiet.disabled}
          >
            {quiet.label}
          </button>
        ) : progressPercent != null ? (
          <span className="oh-split-note" aria-hidden="true">
            {progressPercent}%
          </span>
        ) : null}
      </span>
      {progressPercent !== undefined ? (
        <span
          className="oh-split-ring"
          role="progressbar"
          aria-hidden={held}
          aria-label={title}
          aria-valuenow={progressPercent ?? undefined}
          data-unknown={progressPercent === null || undefined}
        >
          <svg className="oh-split-drawing" viewBox="0 0 36 36" aria-hidden="true">
            <circle className="oh-split-track" cx="18" cy="18" r="15" pathLength="100" />
            <circle
              className="oh-split-fill"
              cx="18"
              cy="18"
              r="15"
              pathLength="100"
              strokeDasharray={`${progressPercent ?? 25} 100`}
            />
          </svg>
        </span>
      ) : main ? (
        <button
          type="button"
          className="oh-control oh-split-press"
          aria-label={main.label}
          data-tip={main.label}
          data-stamped={stamped === notice || undefined}
          onAnimationEnd={(e) => MARKS.includes(e.animationName) && setStamped(null)}
          onClick={
            main.busy
              ? undefined
              : (event) => {
                  setStamped(notice);
                  main.onPress(event);
                }
          }
          aria-busy={main.busy || undefined}
          aria-disabled={main.busy || undefined}
          disabled={main.disabled}
        >
          {icon ? <Icon name={icon} size={18} /> : null}
        </button>
      ) : icon ? (
        <span className="oh-split-sign" aria-hidden="true">
          <Icon name={icon} size={18} />
        </span>
      ) : null}
    </div>
  );
}
