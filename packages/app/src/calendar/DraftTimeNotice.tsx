import { RefusalLine } from "@ohmail/ui/base";
import type { draftTimes } from "./event-draft.js";
import { useText } from "../text/index.js";

export function DraftTimeNotice({ issue }: { issue: ReturnType<typeof draftTimes>["issue"] }) {
  const t = useText("calendar");
  if (issue === "gap") return <RefusalLine>{t("edit.clockGap")}</RefusalLine>;
  if (issue === "laterEnd") return <p role="status">{t("edit.clockLaterEnd")}</p>;
  return issue === "fold" ? <p role="status">{t("edit.clockFold")}</p> : null;
}
