import { Fragment } from "react";
import type { AiFunction, MonthlyAiUsage } from "@ohmail/wire";
import { dayStamp } from "@ohmail/app-logic/text/format";
import { SettingLine, SettingNote, SettingsSheet } from "@ohmail/ui/mail";
import { useLocale, useText, useTimeZone } from "../../text/index.js";
import { AI_NAMESPACE } from "./namespace.js";

const labels = {
  action: "actionChecks",
  actionStreams: "actionStreams",
  actionScreened: "actionScreened",
  screener: "suggestions",
  classify_ingest: "filing",
  draft: "drafting",
  workflow: "workflows",
  propose: "proposals",
} as const satisfies Record<AiFunction, string>;

// Give leftover percentage points to the largest remainders so the labels add up to 100%.
function wholeShares(rows: readonly { count: number }[], total: number) {
  const shares = rows.map((row) => Math.floor((row.count * 100) / total));
  const left = 100 - shares.reduce((sum, share) => sum + share, 0);
  const ranked = rows
    .map((row, index) => ({ index, remainder: (row.count * 100) % total }))
    .sort((a, b) => b.remainder - a.remainder);
  for (const { index } of ranked.slice(0, left)) shares[index]!++;
  return shares;
}

export function MonthlyUsage({ usage }: { usage: MonthlyAiUsage }) {
  const t = useText(AI_NAMESPACE);
  const locale = useLocale();
  const zone = useTimeZone();
  const { amounts, metered, since, renewsAt, setup } = usage;
  const rows = (Object.keys(labels) as AiFunction[])
    .map((name) => ({
      name,
      count: amounts[name] ?? 0,
    }))
    .filter((row) => row.count > 0)
    .sort((a, b) => b.count - a.count);
  const count = rows.reduce((sum, row) => sum + row.count, 0);
  const shares = wholeShares(rows, count);
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  return (
    <SettingsSheet
      title={metered && since ? t("since", { date: dayStamp(since, locale, zone) }) : t("thisMonth")}
    >
      {count || setup ? (
        <>
          <SettingLine wrapValue label={t("total")} value={t(metered ? "spent" : "calls", { count })} />
          {rows.map((row, index) => (
            <Fragment key={row.name}>
              <SettingLine
                dense
                label={t(labels[row.name])}
                value={t("share", { count: row.count, share: percent.format(shares[index]! / 100) })}
              />
              <progress
                className="ai-credits-meter ai-usage-share"
                aria-hidden="true"
                value={row.count}
                max={count}
              />
            </Fragment>
          ))}
          {metered && setup ? (
            <SettingLine wrapValue label={t("setupBudget")} value={t("setupUsed", { count: setup })} />
          ) : null}
        </>
      ) : (
        <SettingNote>{t(metered && since ? "unusedPeriod" : "unused")}</SettingNote>
      )}
      {metered && renewsAt ? (
        <SettingNote>{t("renews", { date: dayStamp(renewsAt, locale, zone) })}</SettingNote>
      ) : null}
    </SettingsSheet>
  );
}
