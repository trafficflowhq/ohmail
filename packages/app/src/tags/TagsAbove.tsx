/** What stands above Tags' columns: its model, and the meeting the reading column reads. */
import type { ReactNode } from "react";
import { TagsModelContext, type TagsModel } from "@ohmail/app-logic/tags";
import { PlaceMeeting } from "../place-list/index.js";
import { useText } from "../text/index.js";
import { useUnreadBlank } from "../text/unread-blank.js";

export function TagsAbove({ model, children }: { model: TagsModel; children: ReactNode }) {
  const t = useText("tags");
  // A letter carrying two tags stands in two groups but is counted once.
  // A closed group still holds its letters, so the tally reads the groups, not only the open rows.
  const unread = new Set<string>();
  for (const group of model.tag === null ? model.groups : [model.list]) {
    for (const row of group.rows) if (row.unread) unread.add(row.id);
  }
  const blank = useUnreadBlank(model.loading, model.count, unread.size);
  return (
    <TagsModelContext.Provider value={model}>
      <PlaceMeeting visit={model.list.visit} blank={blank} steps={{ up: t("step.up"), down: t("step.down") }}>
        {children}
      </PlaceMeeting>
    </TagsModelContext.Provider>
  );
}
