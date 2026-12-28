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
  const label = model.empty ? addressEmpty(model, t, search, false) : t("count", { count });
  /* A count over half an answer is not the count: wait for the archive and the device index. */
  const pass = model.archive?.archive;
  const unsettled =
    model.loading ||
    model.archive?.indexing === true ||
    pass?.state === "searching" ||
    pass?.state === "failed";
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
