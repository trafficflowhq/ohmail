import { useId } from "react";

/** The described words in a hidden node: readers without aria-description support hear them from it. */
export function DescriptionWords({ id, text }: { id: string; text: string }) {
  return (
    <span id={id} hidden>
      {text}
    </span>
  );
}

/** The description for every reader: attributes for those that take aria-description, hidden words for the rest. */
export function useDescriptionWords(text?: string) {
  const id = useId();
  if (!text) return { attrs: {}, words: null };
  return {
    attrs: { "aria-description": text, "aria-describedby": id },
    words: <DescriptionWords id={id} text={text} />,
  };
}
