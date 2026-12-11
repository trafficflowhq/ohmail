/**
 * ACTION AS A PLACE OF THE FRAME: one word in the sidebar directly under the Ohbox, with how many of its letters are
 * unread; on the phone the dock's second slot. It stands only while its switch is on (the ground hides it,
 * `ground.tsx`), also at zero. Its list, the reader's column beside it, and its seat above both. No digit: `g a`.
 */
import { useActionUnread } from "@ohmail/app-logic/action";
import type { PlaceEntry } from "../frame/contract.js";
import { ActionList } from "./ActionList.js";
import { ActionSeat } from "./Seat.js";

/** The count reads the mail ground alone: it is drawn for the frame's life. */
function useActionCount(): { count: string; hot: boolean } | null {
  const unread = useActionUnread();
  return unread !== null && unread > 0 ? { count: String(unread), hot: false } : null;
}

export const actionPlace: PlaceEntry = {
  id: "action",
  body: "action",
  rail: {
    group: "main",
    icon: "bolt",
    label: "title",
    keyHint: "g a",
    keyLabel: "goAction",
    noDigit: true,
    useCount: useActionCount,
  },
  panes: { kind: "columns", List: ActionList, Reading: "reader", Above: ActionSeat, keepsOpen: true },
};
