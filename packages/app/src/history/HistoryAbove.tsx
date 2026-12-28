/** What stands above History's columns: its model, and the meeting the reading column reads. */
import type { ReactNode } from "react";
import { HistoryModelContext, type HistoryModel } from "@ohmail/app-logic/history";
import { ListMoveContext, type ListMove } from "@ohmail/app-logic/reading";
import { PlaceMeeting } from "../place-list/index.js";
import { useText } from "../text/index.js";

export function HistoryAbove({ model, children }: { model: HistoryModel; children: ReactNode }) {
  const t = useText("history");
  const ohbox = useText("ohbox");
  const reader = useText("reader");
  // The blank may count only the whole list: a windowed list is a part, never the total.
  const whole = !model.store.down && model.count === model.list.rows.length;
  const inWhole = whole && (!model.windowed || model.windowed.total === model.list.rows.length);
  const unread = inWhole ? model.list.rows.filter((row) => row.unread).length : 0;
  const label = unread > 0 ? ohbox("blank.unread", { count: unread }) : reader("blank.none");
  const blank = model.loading ? null : { label, hot: unread > 0 };
  const onMessageAction = model.list.verbs?.onMessageAction;
  const move: ListMove | null =
    model.list.visit && onMessageAction
      ? (message, destination) => onMessageAction(`move:${destination}`, message, "letter")
      : null;
  return (
    <HistoryModelContext.Provider value={model}>
      <PlaceMeeting visit={model.list.visit} blank={blank} steps={{ up: t("step.up"), down: t("step.down") }}>
        <ListMoveContext.Provider value={move}>{children}</ListMoveContext.Provider>
      </PlaceMeeting>
    </HistoryModelContext.Provider>
  );
}
