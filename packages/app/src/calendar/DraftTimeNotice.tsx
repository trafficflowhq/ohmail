import { RefusalLine, useSaidOnArrival } from "@ohmail/ui/base";
import type { draftTimes } from "./event-draft.js";
import { useText } from "../text/index.js";

export function DraftTimeNotice({ issue }: { issue: ReturnType<typeof draftTimes>["issue"] }) {
  const t = useText("calendar");
  const held = useSaidOnArrival(issue === "laterEnd" || issue === "fold");
  if (issue === "gap") return <RefusalLine>{t("edit.clockGap")}</RefusalLine>;
  if (issue === "laterEnd" || issue === "fold")
    return (
      <p role="status">
        <span aria-hidden={held || undefined}>
          {t(issue === "laterEnd" ? "edit.clockLaterEnd" : "edit.clockFold")}
        </span>
      </p>
    );
  return null;
}
