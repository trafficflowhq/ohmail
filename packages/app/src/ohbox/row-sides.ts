/** Swipe toward a definite read state. The shortcuts use the same read actions as the rest of the Ohbox. */
import type { RefObject } from "react";
import type { OhboxRow } from "@ohmail/client-engine";
import type { OhboxListModel } from "@ohmail/app-logic/ohbox";
import type { RowSides, SideVerb } from "../touch/index.js";
import type { useText } from "../text/index.js";

export function ohboxRowSides(
  model: RefObject<OhboxListModel>,
  row: OhboxRow,
  t: ReturnType<typeof useText>,
  /** The swipe to the right sends the sender on (News, from the Ohbox); Mark unread stays in the reader. */
  route?: SideVerb,
): RowSides {
  return {
    right: route ?? {
      label: t("actionMarkUnread"),
      icon: "unread",
      press: () => model.current.markUnread(row.openTarget),
    },
    left: { label: t("actionMarkRead"), icon: "read", press: () => model.current.markRowRead(row) },
  };
}
