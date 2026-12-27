/**
 * Swipe toward a definite read state, and only toward the one the row has not: a swipe that would change nothing
 * does not move the row. The shortcuts use the same read actions as the rest of the Ohbox.
 */
import type { RefObject } from "react";
import type { OhboxRow } from "@ohmail/client-engine";
import type { OhboxListModel } from "@ohmail/app-logic/ohbox";
import { mayMarkUnread } from "@ohmail/app-logic/reader";
import type { RowSides, SideVerb } from "../touch/index.js";
import type { useText } from "../text/index.js";

export function ohboxRowSides(
  model: RefObject<OhboxListModel>,
  row: OhboxRow,
  t: ReturnType<typeof useText>,
  unread: boolean,
  /** The swipe to the right sends the sender on (News, from the Ohbox); the one to the left is then both read states. */
  route?: SideVerb,
): RowSides {
  const markRead: SideVerb = {
    label: t("actionMarkRead"),
    icon: "read",
    press: () => model.current.markRowRead(row),
  };
  const markUnread: SideVerb = {
    label: t("actionMarkUnread"),
    icon: "unread",
    press: () => model.current.markUnread(row.openTarget),
  };
  if (unread) return route ? { right: route, left: markRead } : { left: markRead };
  if (!mayMarkUnread(row.openTarget)) return route ? { right: route } : {};
  return route ? { right: route, left: markUnread } : { right: markUnread };
}
