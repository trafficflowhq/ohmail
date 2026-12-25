import { useContext } from "react";
import { emptyOf } from "@ohmail/app-logic/screener";
import { NONE } from "../../host/index.js";
import { ScreenerAboveContext } from "../../screener/contract.js";
import { useLocale, useText } from "../../text/index.js";
import type { PaneSummary } from "../contract.js";

/** Use the same readiness rules as the Screener's own section counts. */
export function useScreenerSummary(): PaneSummary | null {
  const above = useContext(ScreenerAboveContext);
  const t = useText("settingsMenu");
  const locale = useLocale();
  if (!above) return null;
  const { model, beside } = above;
  /* While the store's import is still open an empty waiting list is withheld: say no verdict then. A count is said. */
  const none = model.queueSettled && model.waitingCount === 0;
  const surface = none ? emptyOf("waiting", model, beside.facts, 0) : null;
  const importing = surface?.kind === "withheld" && surface.why === "importing";
  const copied = model.queueSettled && !beside.facts.owed && model.copyBehind !== true;
  const value =
    model.queueSettled && !importing
      ? model.waitingCount === 0 && !beside.facts.owed && !beside.facts.notOrganizingYet
        ? t("screenerDecided")
        : t("screenerWaiting", { count: model.waitingCount })
      : undefined;
  const details = copied
    ? [
        t("screenerScreened", { count: model.screenedOut.length + (model.pendingCounts?.screened ?? 0) }),
        ...(beside.junk === NONE
          ? [t("screenerSpam", { count: model.spam.length + (model.pendingCounts?.spam ?? 0) })]
          : []),
      ]
    : [];
  return {
    value,
    detail: details.join(" · ") || undefined,
    count:
      model.queueSettled && model.waitingCount
        ? new Intl.NumberFormat(locale).format(model.waitingCount)
        : undefined,
  };
}
