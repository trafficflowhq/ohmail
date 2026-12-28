import { useMemo } from "react";
import { Icon } from "@ohmail/ui/base";
import { useLocale, useText, type Text } from "../text/index.js";
import type { ActivityRow } from "./sync-activity.js";

function checkLabel(t: Text, row: Pick<ActivityRow, "age" | "live">) {
  if (row.live) return t("live");
  const { age } = row;
  if (age === null) return t("notChecked");
  if (!Number.isFinite(age) || age < 0) return t("checkTimeUnknown");
  const minutes = Math.floor(age / 60_000);
  if (!minutes) return t("checkedNow");
  if (minutes < 60) return t("checkedMinutes", { n: minutes });
  if (minutes < 1440) return t("checkedHours", { n: Math.floor(minutes / 60) });
  return t("checkedDays", { n: Math.floor(minutes / 1440) });
}

export function SyncStatus({
  source,
  row,
  waiting,
  confirmed,
}: {
  source?: string;
  row: Pick<ActivityRow, "age" | "live">;
  waiting: boolean;
  confirmed: boolean;
}) {
  const t = useText("sync");
  const locale = useLocale();
  const description = waiting ? t("pulling") : confirmed ? t("checkedNow") : checkLabel(t, row);
  const minutes = row.age === null ? NaN : Math.floor(row.age / 60_000);
  const unit = minutes >= 1440 ? "day" : minutes >= 60 ? "hour" : "minute";
  const amount =
    unit === "day" ? Math.floor(minutes / 1440) : unit === "hour" ? Math.floor(minutes / 60) : minutes;
  const elapsed = useMemo(() => {
    // Older WebViews throw RangeError here; without the formatter the ask icon stands instead.
    try {
      return new Intl.NumberFormat(locale, { style: "unit", unit }).format;
    } catch (error) {
      if (error instanceof RangeError) return null;
      throw error;
    }
  }, [locale, unit]);
  if (source && !waiting)
    return (
      <span className="sync-kind sync-issue">
        <Icon name="warn" size={16} />
        {source}
      </span>
    );
  return (
    <span className="sync-kind" title={description}>
      <span className="oh-vh">{description}</span>
      {waiting ? (
        <Icon name="pull" size={18} className="sync-checking" />
      ) : !confirmed && row.live ? (
        <i className="sync-live" aria-hidden="true" />
      ) : confirmed || minutes === 0 ? (
        <Icon name="check" size={18} className="oh-sync-tick" />
      ) : amount > 0 && Number.isFinite(amount) && elapsed ? (
        <span aria-hidden="true" className="sync-elapsed">
          {elapsed(amount)}
        </span>
      ) : (
        <Icon name="ask" size={16} />
      )}
    </span>
  );
}
