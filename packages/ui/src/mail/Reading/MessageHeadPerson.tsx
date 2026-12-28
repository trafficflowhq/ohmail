import type { CSSProperties } from "react";
import { useDescriptionWords } from "../../base/DescriptionWords.js";

/** Somebody the head names, optionally with a contact action. */
export interface HeadPerson {
  name: string;
  fieldLabel?: string;
  /** The field to say, when speech differs from the visible label. */
  spokenField?: string;
  title?: string;
  textOnly?: boolean;
  own?: boolean;
  /** Their card stands open: the name says so (`aria-expanded`). */
  expanded?: boolean;
  onPress?: (anchor: HTMLElement) => void;
}

export function MessageHeadPerson({ person }: { person: HeadPerson }) {
  const own = person.own ? "" : undefined;
  const title = person.title === person.name ? undefined : person.title;
  const description = [person.spokenField ?? person.fieldLabel, title]
    .filter((part) => part !== undefined && part !== "")
    .join(" ");
  const said = useDescriptionWords(description === "" ? undefined : description);
  if (person.textOnly) {
    return (
      <span className="oh-messagehead-person" data-own={own}>
        {person.name}
      </span>
    );
  }
  return (
    <>
      <button
        type="button"
        className="oh-control oh-messagehead-person"
        data-own={own}
        style={{ "--oh-messagehead-letters": person.name.length } as CSSProperties}
        aria-haspopup="dialog"
        aria-expanded={person.expanded ?? false}
        {...said.attrs}
        data-tip={person.title}
        onClick={(event) => person.onPress?.(event.currentTarget)}
      >
        {person.name}
      </button>
      {said.words}
    </>
  );
}
