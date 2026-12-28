import type { ReactNode } from "react";
import type { IconName } from "../../icons/Icon.js";
import { Button } from "../Primitives/Button.js";
import { EndDot } from "../Primitives/EndDot.js";
import { Mark } from "../Primitives/Mark.js";
import { useSaidOnArrival } from "../said-on-arrival.js";
import "./empty.css";

export interface EmptyProps {
  /** What the place says, once. It ends in the dot. */
  label: string;
  /** One detail under the label. */
  line?: string;
  /** Hot while something waits. */
  hot?: boolean;
  /** The product's mark over the label, as its letters: only on the welcome and where everything is decided. */
  mark?: string;
  /**
   * At most one button: it runs on a press, or it goes to an address as a link (a place that works before any
   * script). `kind: "ink"` where the place is a view's whole content and this is its one way on (everything is
   * decided: on to the Ohbox); left out, a second button, as a list that is empty beside other controls draws it.
   * `keyHint`: the key that runs it, as it is printed: drawn for the eye; a sequence of keys is not handed as a
   * shortcut.
   */
  act?: { label: string; icon?: IconName; kind?: "ink"; keyHint?: string } & (
    { onPress: () => void; href?: never } | { href: string; onPress?: never }
  );
  /** The label is said: it stands as one status region and updates in place when the words change. */
  announceLabel?: boolean;
}

/** The label of an announced Empty: one status, its words held from a reader for a frame, then given. */
function SpeakingLabel({ children }: { children: ReactNode }) {
  const held = useSaidOnArrival(true);
  return (
    <p className="oh-text oh-display oh-empty-label" role="status">
      <span aria-hidden={held || undefined}>{children}</span>
    </p>
  );
}

/** A place with nothing in it says so, once: a label, a label and one button, or the mark with a label. */
export function Empty({ label, line, hot, mark, act, announceLabel = false }: EmptyProps) {
  const endDot = <EndDot kind={hot && !mark ? "hot" : "ink"}>{label}</EndDot>;
  return (
    <div className="oh-empty">
      {mark ? <Mark hot={hot}>{mark}</Mark> : null}
      {announceLabel ? (
        <SpeakingLabel>{endDot}</SpeakingLabel>
      ) : (
        <p className="oh-text oh-display oh-empty-label">{endDot}</p>
      )}
      {line ? <p className="oh-text oh-empty-line">{line}</p> : null}
      {act ? (
        <div className="oh-empty-acts">
          {act.href !== undefined ? (
            <Button kind={act.kind ?? "two"} icon={act.icon} keyHint={act.keyHint} href={act.href}>
              {act.label}
            </Button>
          ) : (
            <Button kind={act.kind ?? "two"} icon={act.icon} keyHint={act.keyHint} onPress={act.onPress}>
              {act.label}
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}
