import { useMailPatterns } from "./patterns.js";
import { Notice } from "@ohmail/ui/base";
import { dayShort, useEarlier, yearOf, type HeldEdge } from "@ohmail/app-logic/calendar";
import { useLocale, useText } from "../text/index.js";

export function HeldNotice({
  edge,
  first,
  last = first,
  today,
  className,
}: {
  edge: HeldEdge;
  first: string;
  last?: string;
  today: string;
  className: string;
}) {
  const t = useText("calendar");
  const settings = useText("calsettings");
  const locale = useLocale();
  const preview = useMailPatterns();
  const later = preview && edge.later !== null && (!edge.earlier || first >= edge.earlier);
  const earlier = useEarlier(edge, later ? last : first, later);
  if (earlier.kind === "none" || earlier.press === null) return null;
  return (
    <div className={className}>
      <Notice
        place="bar"
        title={edge.provider === "microsoft" ? settings("way.microsoft") : t("landmark")}
        progressPercent={preview && earlier.busy ? null : undefined}
        line={
          preview && earlier.busy
            ? t(later ? "busyLater" : "busyEarlier")
            : earlier.failed
              ? t(later ? "held.failedLater" : "held.failed")
              : t(later ? "untilHeld" : "held.from", { day: dayShort(earlier.from, locale, yearOf(today)) })
        }
        acts={
          preview && earlier.busy
            ? undefined
            : [{ label: t(later ? "loadLater" : "held.load"), onPress: earlier.press }]
        }
      />
    </div>
  );
}
