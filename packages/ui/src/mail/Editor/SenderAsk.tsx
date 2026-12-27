import { useId, type RefObject } from "react";
import { Button } from "../../base/index.js";
import { useReplacementFocus } from "../../base/use-replacement-focus.js";
import "./recipients.css";

interface SenderAnswer {
  label: string;
  onPress: () => void;
  /** It is on its way. */
  busy?: boolean;
}

/** One question about who a letter goes from: its two buttons answer it, and nothing else does. */
export interface SenderQuestion {
  question: string;
  use: SenderAnswer;
  leave: SenderAnswer;
  /** The answer did not land. */
  refusal?: string;
}

/* Where the keys go when the question leaves with them on it: the first place to type. Not on a phone, whose keyboard
   would open over the letter. */
const TYPE_PLACE = ':root:not([data-touch="1"], [data-device="phone"]) [data-type]';

/** The question under the From line. It never takes the keys; once answered, `said` names the sender to a screen reader. */
export function SenderAsk({
  ask,
  said,
  root,
}: {
  ask: SenderQuestion | undefined;
  said: string | undefined;
  root: RefObject<HTMLElement | null>;
}) {
  const question = useId();
  const keys = useReplacementFocus(root, TYPE_PLACE);
  if (!ask && !said) return null;
  return (
    <>
      {ask ? (
        <div className="oh-recipients-ask" role="group" aria-labelledby={question} {...keys}>
          <span id={question} className="oh-text">
            {ask.question}
          </span>
          <span className="oh-recipients-ask-answers">
            <Button kind="two" size="s" wrap busy={ask.use.busy} onPress={ask.use.onPress}>
              {ask.use.label}
            </Button>
            <Button kind="quiet" size="s" wrap busy={ask.leave.busy} onPress={ask.leave.onPress}>
              {ask.leave.label}
            </Button>
          </span>
          {ask.refusal ? (
            <p role="alert" className="oh-text oh-recipients-ask-refusal">
              {ask.refusal}
            </p>
          ) : null}
        </div>
      ) : null}
      <span className="oh-vh" role="status">
        {said}
      </span>
    </>
  );
}
