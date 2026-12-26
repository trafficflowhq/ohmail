/** What Calendar accounts says in the menu, from the mirror alone: how many, and whether one needs attention. */
import { useEffect, useState } from "react";
import { accountsOf } from "@ohmail/app-logic/calendar/setup";
import type { PaneSummary } from "../../settings/contract.js";
import { useLocale, useText } from "../../text/index.js";
import { calendarCheckDeadline } from "../../calendar/connection-notice.js";
import { useCalendarMirror } from "../../calsetup/index.js";
import { useSharedCalendarSettings } from "../settings-read.js";

export function useAccountsSummary(): PaneSummary | null {
  const t = useText("calsettings");
  const locale = useLocale();
  const mirror = useCalendarMirror();
  const said = useSharedCalendarSettings()?.said;
  const off = said?.enabledAt === null && !said.unconfigured;
  const accounts = mirror !== null && !off ? accountsOf(mirror.connections, mirror.calendars) : [];
  const now = Date.now();
  // The first millisecond past the earliest check that is due wakes the summary; the tick re-reads the clock.
  const deadline = accounts.reduce(
    (earliest, account) =>
      account.state === "inStep" ? Math.min(earliest, calendarCheckDeadline(account.connection)) : earliest,
    Infinity,
  );
  const overdue = deadline <= now;
  const [tick, arm] = useState(0);
  useEffect(() => {
    if (!Number.isFinite(deadline) || overdue) return;
    const timer = setTimeout(
      () => arm((n) => n + 1),
      Math.min(2147483647, Math.max(0, deadline - Date.now())),
    );
    return () => clearTimeout(timer);
  }, [deadline, tick, overdue]);
  if (mirror === null) return null;
  if (off) return { value: t("view.off") };
  const out = accounts.some((a) => a.state === "signedOut");
  const failing = accounts.some((a) => a.state === "failing");
  const removing = accounts.some((a) => a.state === "removing");
  const ways = [...new Set(accounts.map(({ way }) => t(`way.${way}`)))];
  return {
    count: accounts.length ? new Intl.NumberFormat(locale).format(accounts.length) : undefined,
    detail: ways.length
      ? new Intl.ListFormat(locale, { type: "unit", style: "short" }).format(ways)
      : undefined,
    value: t(
      out
        ? "accounts.state.signedOut"
        : failing
          ? "accounts.state.failing"
          : overdue
            ? "accounts.state.overdue"
            : removing
              ? "accounts.state.removing"
              : accounts.length
                ? "accounts.state.inStep"
                : "accounts.noneShort",
    ),
    hot: out,
  };
}
