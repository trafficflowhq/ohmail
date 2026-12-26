/** Settings › Action: its own section, after the Screener, with its line in the menu. */
import { useActionExcluded, useActionUnread } from "@ohmail/app-logic/action";
import { useFrame } from "../../frame/commands.js";
import { useGroundShows } from "../../frame/hidden-places.js";
import { useText } from "../../text/index.js";
import type { PaneSheet, PaneSummary } from "../contract.js";
import { inSheet } from "../PageFoot.js";
import { SCREENER_NAMESPACE } from "../screener/namespace.js";
import { useNeedsActionSettings } from "../screener/useLearningSettings.js";
import { NeedsActionSheet } from "./NeedsActionSheet.js";

export { NeedsActionSheet } from "./NeedsActionSheet.js";

/** The section's body: the sheet over the host's screening wire; nothing where the host carries none (the demo). */
export function NeedsActionPane({
  usage,
  sheet,
}: {
  usage?: import("@ohmail/wire").MonthlyAiUsage;
  sheet?: PaneSheet;
}) {
  const needsAction = useNeedsActionSettings();
  return needsAction ? (
    <NeedsActionSheet usage={usage} needsAction={needsAction} sheet={sheet} />
  ) : (
    inSheet(sheet, null)
  );
}

/** Its line in the menu, from memory alone: "On · 3 unread · 2 excluded", "On · All read", or "Off". */
export function useNeedsActionSummary(): PaneSummary | null {
  const { host } = useFrame();
  const shown = useGroundShows("action");
  const unread = useActionUnread();
  const excluded = useActionExcluded(host.session.scope);
  const menu = useText("settingsMenu");
  const t = useText(SCREENER_NAMESPACE);
  if (!shown) return { value: menu("off") };
  const read =
    unread === null
      ? null
      : unread > 0
        ? t("needsAction.summaryUnread", { count: unread })
        : t("needsAction.summaryAllRead");
  const detail = [read, excluded === null ? null : t("needsAction.summaryExcluded", { count: excluded })]
    .filter((part): part is string => part !== null)
    .join(" · ");
  return {
    value: menu("on"),
    ...(detail ? { detail } : {}),
    ...(unread ? { count: String(unread) } : {}),
  };
}
