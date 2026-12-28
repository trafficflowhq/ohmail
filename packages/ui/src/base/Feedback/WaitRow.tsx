import { useRef, useId, type ReactNode } from "react";
import { Icon } from "../../icons/Icon.js";
import { Button } from "../Primitives/Button.js";
import { useReplacementFocus } from "../use-replacement-focus.js";
import "./wait-row.css";

export interface WaitRowProps {
  /** What waits. */
  what: ReactNode;
  /** About which letter, where it is about one. */
  about?: string;
  /** Why it waits, or why it was not applied. */
  why: string;
  /** It was refused: the reason stands in ink, with the warning sign. */
  refused?: boolean;
  /** Its own answers: the first a second button, the other a word. */
  acts?: readonly { label: string; onPress: () => void; busy?: boolean }[];
}

/** One thing that waits, in the list of what waits: what, about which letter, why, and its own answers. */
export function WaitRow({ what, about, why, refused, acts }: WaitRowProps) {
  // Repeated rows say which wait an answer belongs to through these ids on what, about and why.
  const own = useId();
  const whatId = `${own}-what`;
  const aboutId = `${own}-about`;
  const whyId = `${own}-why`;
  const detail = [about ? aboutId : undefined, whyId].filter(Boolean).join(" ");
  const said = [whatId, detail].filter(Boolean).join(" ");
  // When an action goes away the row itself is a safe resting point for the place.
  const seat = useRef<HTMLDivElement>(null);
  const stay = useReplacementFocus(seat, (host) => host);
  return (
    <div
      ref={seat}
      className="oh-waitrow"
      role="listitem"
      aria-labelledby={whatId}
      aria-describedby={detail}
      tabIndex={-1}
      data-refused={refused ? "" : undefined}
      onFocus={stay.onFocus}
      onBlur={stay.onBlur}
    >
      <p className="oh-text oh-waitrow-say">
        <b className="oh-waitrow-what" id={whatId}>
          {what}
        </b>
        {about ? (
          <span className="oh-waitrow-about" id={aboutId}>
            {about}
          </span>
        ) : null}
        <span className="oh-waitrow-why" id={whyId}>
          {refused ? <Icon name="warn" size={16} /> : null}
          <span>{why}</span>
        </span>
      </p>
      {acts?.length ? (
        <span className="oh-waitrow-acts">
          {acts.map((act, i) => (
            <Button
              key={act.label}
              size="s"
              kind={i ? "quiet" : "two"}
              onPress={act.onPress}
              busy={act.busy}
              describedBy={said}
            >
              {act.label}
            </Button>
          ))}
        </span>
      ) : null}
    </div>
  );
}
