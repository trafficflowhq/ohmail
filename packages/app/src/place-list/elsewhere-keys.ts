/** The arrow keys from a list's own search field into the letters found elsewhere, and among them. */
import type { KeyboardEvent } from "react";

/** A plain arrow: a held key belongs to the browser or to the person's own keys, not to this field. */
export const plainArrow = (event: KeyboardEvent, key: "ArrowDown" | "ArrowUp") =>
  event.key === key && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;

/** A letter under Elsewhere, as the keys find it. */
export const ELSEWHERE_ROW = "[data-quick-row] .oh-row";

/** Up and Down walk the letters under Elsewhere: they are not the list's, whose own keys pass them by. */
export const walkElsewhere = (event: KeyboardEvent<HTMLElement>) => {
  const step = plainArrow(event, "ArrowDown") ? 1 : plainArrow(event, "ArrowUp") ? -1 : 0;
  if (step === 0) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(ELSEWHERE_ROW)];
  const next = rows[rows.indexOf(event.target as HTMLElement) + step];
  if (!rows.includes(event.target as HTMLElement) || (next === undefined && step === -1)) return;
  event.preventDefault();
  event.stopPropagation();
  next?.focus();
};
