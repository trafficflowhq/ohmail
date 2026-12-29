/** What stands above an address's columns: its model, and the meeting the reading column reads. */
import type { ReactNode } from "react";
import { AddressModelContext, type AddressModel } from "@ohmail/app-logic/address";
import { PlaceMeeting } from "../place-list/index.js";
import { useText } from "../text/index.js";
import { addressEmpty } from "./empty-label.js";

export function AddressAbove({ model, children }: { model: AddressModel; children: ReactNode }) {
  const t = useText("address");
  const search = useText("search");
  /* A filter narrows the list, so its count is what the list holds; without one, the direction's total. */
  const count = model.query.trim() ? model.list.rows.length : model.counts[model.side];
  /* A count over half an answer is not the count: wait for the archive and the device index. */
  const pass = model.archive?.archive;
  const unsettled =
    model.loading ||
    model.archive?.indexing === true ||
    pass?.state === "searching" ||
    pass?.state === "failed";
  /* Where the archive answered the direction on screen, its whole-mailbox total stands in for the
     page's size: the archive outgrows the loaded count, or counts up to a cap (atLeast). */
  const whole =
    pass?.state === "ready" &&
    pass.direction === (model.side === "all" ? "any" : model.side) &&
    !model.query.trim() &&
    model.list.rows.length > 0 &&
    (pass.total > count || (pass.total === count && pass.atLeast === true))
      ? pass
      : null;
  const label = model.empty
    ? addressEmpty(model, t, search, false)
    : whole
      ? search(`addressArchive${whole.importing ? "Synced" : ""}${whole.atLeast ? "AtLeast" : ""}`, {
          count: whole.total,
        })
      : t("count", { count });
  return (
    <AddressModelContext.Provider value={model}>
      <PlaceMeeting
        visit={model.list.visit}
        blank={unsettled ? null : { label, hot: false }}
        steps={{ up: t("step.up"), down: t("step.down") }}
      >
        {children}
      </PlaceMeeting>
    </AddressModelContext.Provider>
  );
}
