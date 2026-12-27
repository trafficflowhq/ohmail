import type { ComponentProps } from "react";

/**
 * THE CHOICES LIST INSIDE A DIALOG: a real named menu while it holds something to choose, so a reader can name the
 * list; when it holds nothing it stays an anonymous group, never an empty menu.
 */
export function DialogChoices({
  label,
  populated = true,
  ...rest
}: { label: string; populated?: boolean } & ComponentProps<"div">) {
  return <div {...rest} role={populated ? "menu" : undefined} aria-label={populated ? label : undefined} />;
}
