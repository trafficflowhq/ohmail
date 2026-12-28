/**
 * The unread blank above a place's columns. A count is a claim about the whole pile, so the number
 * is stated only once the model's own total (the countWhen readiness signal) is in hand; before
 * that, the blank reads as no unread mail, and while loading it is withheld entirely.
 */
import { useText } from "./index.js";

export interface UnreadBlank {
  readonly label: string;
  readonly hot: boolean;
}

export function useUnreadBlank(
  loading: boolean,
  count: number | undefined,
  unread: number,
): UnreadBlank | null {
  const ohbox = useText("ohbox");
  const reader = useText("reader");
  if (loading) return null;
  if (count === undefined || unread === 0) return { label: reader("blank.none"), hot: false };
  return { label: ohbox("blank.unread", { count: unread }), hot: true };
}
