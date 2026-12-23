import type { useText } from "../text/index.js";
import type { SideVerb } from "./contract.js";

/** The read side of a letter's swipe: the state it has not, so that a swipe always does what it says. */
export function readSide(
  unread: boolean,
  reader: ReturnType<typeof useText>,
  press: (to: "read" | "unread") => void,
): SideVerb {
  return unread
    ? { label: reader("verb.markRead"), icon: "read", press: () => press("read") }
    : { label: reader("verb.markUnread"), icon: "unread", press: () => press("unread") };
}
