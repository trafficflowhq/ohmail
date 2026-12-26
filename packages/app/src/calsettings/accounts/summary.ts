/** What Calendar accounts says in the menu, from the mirror alone: how many, and whether one needs attention. */
import { accountsOf } from "@ohmail/app-logic/calendar/setup";
import type { PaneSummary } from "../../settings/contract.js";
import { useLocale, useText } from "../../text/index.js";
import { calendarCheckDeadline, useCalendarWake } from "../../calendar/connection-notice.js";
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
  const deadline = accounts.reduce(
    (earliest, account) =>
      account.state === "inStep" ? Math.min(earliest, calendarCheckDeadline(account.connection)) : earliest,
    Infinity,
  );
  const overdue = deadline <= now;
  // The first millisecond past the earliest check that is due wakes the summary; the tick re-reads the clock.
  useCalendarWake(overdue ? Infinity : deadline);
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
