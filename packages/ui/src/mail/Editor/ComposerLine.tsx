import type { ReactNode } from "react";
import { Avatar, Button } from "../../base/index.js";
import "./composer-line.css";

export interface ComposerLineProps {
  /** The line's name for a screen reader, and what a press on it does: "Reply to Giulia Ferrari". */
  label: string;
  /** Who it goes to: their circle starts the line. */
  person?: { name: string; address: string };
  /** The first words written; left out, `placeholder` stands in the second ink. */
  words?: string;
  placeholder: string;
  /** A press on the line: the reply opens again, its text kept. */
  onOpen?: () => void;
  /** Opens it expanded. */
  expand?: { label: string; onPress?: () => void };
  /** Its own Send, the one ink capsule. */
  send?: ReactNode;
}

/**
 * A reply put aside as one line, in the action panel's shape and at its place: where the window is short or under a
 * finger, the conversation takes the room and the reply waits here with its text.
 */
export function ComposerLine({ label, person, words, placeholder, onOpen, expand, send }: ComposerLineProps) {
  return (
    <section className="oh-composerline" aria-label={label}>
      <button type="button" className="oh-control oh-composerline-field" aria-label={label} onClick={onOpen}>
        {person ? <Avatar name={person.name} address={person.address} size="xs" /> : null}
        <span className="oh-composerline-words" data-placeholder={words ? undefined : ""}>
          {words || placeholder}
        </span>
      </button>
      {expand ? <Button kind="quiet" icon="expand" label={expand.label} onPress={expand.onPress} /> : null}
      {send}
    </section>
  );
}
