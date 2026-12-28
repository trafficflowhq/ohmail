import type { Ref } from "react";
import { useId } from "react";
import { Button } from "../../base/index.js";
import { Icon } from "../../icons/Icon.js";
import "./warn-row.css";

/**
 * When the way on goes away while it still holds the keys (a refusal becoming a loading line), the keys land on
 * the reading scroller: the letter keeps the keyboard. Where the keys have moved on, nothing is touched.
 */
export const keepTheKeys: Ref<HTMLButtonElement> = (button) => {
  if (!button) return;
  return () => {
    if (button === button.ownerDocument.activeElement) {
      button.closest<HTMLElement>("[data-reading-scroll]")?.focus({ preventScroll: true });
    }
  };
};

export interface WarnRowProps {
  /** What went wrong, as one whole sentence. */
  children: string;
  /** The way on. `busy`: it is being tried, and the label says so. */
  way?: { label: string; busy?: boolean; onPress?: () => void };
}

/** A refusal in ink, bold, with the warning sign, and the way on beside it. */
export function WarnRow({ children, way }: WarnRowProps) {
  const sentence = useId();
  /* The button's description is this row's own words, unless the label already says them. */
  const described = way !== undefined && way.label !== children ? sentence : undefined;
  const warn = (
    <p className="oh-text oh-warnrow-warn" role="alert">
      <Icon name="warn" size={18} />
      <span id={described} className="oh-warnrow-words">
        {children}
      </span>
    </p>
  );
  if (!way) return warn;
  return (
    <div className="oh-warnrow" aria-busy={way.busy || undefined}>
      {warn}
      <Button
        kind="two"
        size="s"
        busy={way.busy}
        onPress={way.onPress}
        describedBy={described}
        ref={keepTheKeys}
      >
        {way.label}
      </Button>
    </div>
  );
}
