import type { ComponentPropsWithRef } from "react";
import { useDescriptionWords } from "../../base/DescriptionWords.js";

/** A button with a description for readers of every age: the attribute, and hidden words for the rest. */
export function PlaceButton({
  description,
  children,
  ...rest
}: ComponentPropsWithRef<"button"> & { description?: string }) {
  const said = useDescriptionWords(description);
  return (
    <button type="button" {...rest} {...said.attrs}>
      {children}
      {said.words}
    </button>
  );
}
