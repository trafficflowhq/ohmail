import type { Ref } from "react";
import { useEffect, useId, useState } from "react";
import { Icon, type IconName } from "../../icons/Icon.js";
import { Button } from "../Primitives/Button.js";
import { useSaidOnArrival } from "../said-on-arrival.js";
import "./refusal-line.css";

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

export interface RefusalLineProps {
  /** Why it did not act: the cause first, in one line. */
  children: string;
  /** The sign before it. Left out: the warning sign. */
  icon?: IconName;
  /** The one way on. */
  way?: { label: string; onPress: () => void };
  /** At the line's start, and broken wherever it must: a file's name that does not fit. */
  start?: boolean;
  /**
   * It answers a press: said at once, and it can be handed the keys (the form brings it into view and puts the keys
   * on it through `ref`, so a person who pressed by the keyboard is where the answer is). Tab never stops on it.
   * Left out: a status, said when the reader is free.
   */
  alert?: boolean;
  ref?: Ref<HTMLParagraphElement>;
}

/** One line over a control that names why it did not act, with the one way on. Ink, bold, no colour, no box. */
export function RefusalLine({ children, icon, way, start, alert, ref }: RefusalLineProps) {
  /* A status arriving on a running page holds its words for two frames; an alert is said at once. */
  const held = useSaidOnArrival(!alert);
  const sentence = useId();
  /* The button's description is this line's own words, unless the label already says them. */
  const described = way !== undefined && way.label !== children ? sentence : undefined;
  /* The sentence the button's focus already carried to a reader; the status must not repeat it. */
  const [early, setEarly] = useState<string | undefined>(undefined);
  useEffect(() => {
    setEarly(undefined);
  }, [children, alert]);
  return (
    <p
      ref={ref}
      className="oh-text oh-refusal"
      role={alert ? "alert" : "status"}
      aria-live={early !== undefined && early === children && !alert ? "off" : undefined}
      tabIndex={alert ? -1 : undefined}
      data-start={start ? "" : undefined}
      onFocus={(event) => {
        if (held && described && event.target instanceof HTMLButtonElement) setEarly(children);
      }}
    >
      <Icon name={icon ?? "warn"} size={18} />
      <span id={described} className="oh-refusal-say" aria-hidden={held || undefined}>
        {children}
      </span>
      {way ? (
        <Button kind="two" size="s" onPress={way.onPress} describedBy={described} ref={keepTheKeys}>
          {way.label}
        </Button>
      ) : null}
    </p>
  );
}
