import { createContext, useContext } from "react";
import { ConsentContext } from "@ohmail/app-logic/consent";
import { dateStamp } from "@ohmail/app-logic/text/format";
import { useLocale, useText, useTimeZone } from "../text/index.js";
import type { PaneSummary } from "./contract.js";

export function useHelpLine(): PaneSummary | null {
  const reports = useContext(ConsentContext)?.faultReports;
  const t = useText("settingsMenu");
  return typeof reports === "boolean" ? { value: t(reports ? "reportsOn" : "reportsOff") } : null;
}

export function useInviteLine(count: number | null): PaneSummary | null {
  const t = useText("settingsMenu");
  return count === null ? null : { value: t("openInvites", { count }) };
}

export interface DeviceLabel {
  current?: boolean;
  named?: boolean;
  kind?: string;
  label?: string | null;
}
export function useDeviceLine(devices: readonly DeviceLabel[] | null, otherBrowsers = 0): PaneSummary | null {
  const t = useText("settingsMenu");
  if (!devices) return null;
  if (!Array.isArray(devices) || devices.some((device) => !device || typeof device !== "object")) return null;
  const names = [...devices]
    .sort((a, b) => Number(!!b.current) - Number(!!a.current))
    .slice(0, 3)
    .map(({ current, kind, label, named }) => {
      const mac = kind === "mac" || kind === "macos" || kind === "desktop-macos";
      if (current) return t(mac ? "thisMac" : "thisDevice");
      const desktop = mac
        ? "Mac"
        : kind === "desktop-linux" || kind === "linux"
          ? "Linux"
          : kind === "desktop-windows" || kind === "windows"
            ? "Windows"
            : null;
      const minted = desktop && label === `ohmail for ${desktop}`;
      if (named !== false && !minted && typeof label === "string" && label.trim() && !label.includes("@"))
        return label.trim();
      if (desktop) return desktop;
      if (kind === "mobile-ios" || kind === "ios") return "iOS";
      if (kind === "mobile-android" || kind === "android") return "Android";
      return t(kind === "web" ? "browser" : "device");
    });
  return {
    value: t("deviceCount", { count: devices.length + otherBrowsers }),
    detail: names.join(", ") || undefined,
  };
}

export interface FactorFacts {
  totp?: boolean;
  webauthn?: boolean;
  recoveryCodes?: boolean;
  recoveryCount?: number;
}
export const SessionFactors = createContext<FactorFacts | undefined>(undefined);

export function useSessionSecurity() {
  return useSecurityLine(useContext(SessionFactors));
}

export function useSecurityLine(facts?: FactorFacts): PaneSummary | null {
  const t = useText("settingsMenu");
  if (typeof facts?.totp !== "boolean" || typeof facts.webauthn !== "boolean") return null;
  if (!facts.totp && !facts.webauthn) return { value: t("factorOff") };
  const count = facts.recoveryCodes === false ? 0 : facts.recoveryCount;
  const detail = [
    typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? t("codesLeft", { count }) : null,
    facts.webauthn ? t("passkey") : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return { value: t("factorOn"), detail: detail || undefined };
}

export interface PlanFacts {
  self?: boolean;
  plan?: string | null;
  interval?: string;
  state?: string;
  trialProgress?: { day: number; total: number };
  trialEndsAt?: string | null;
  graceUntil?: string | null;
}
export function usePlanLine(facts: PlanFacts): PaneSummary | null {
  const t = useText("settingsMenu");
  const locale = useLocale();
  const timeZone = useTimeZone();
  if (facts.self) return { value: t("selfHosted") };
  const plan =
    facts.plan === "plus"
      ? "Plus"
      : facts.plan === "solo"
        ? "Solo"
        : facts.plan === "pro"
          ? "Pro"
          : undefined;
  const interval =
    facts.interval === "year" ? t("yearly") : facts.interval === "month" ? t("monthly") : undefined;
  const expired =
    facts.state === "trialing" && !!facts.trialEndsAt && Date.parse(facts.trialEndsAt) <= Date.now();
  const trial = facts.state === "trialing" && !expired;
  const overdue = facts.state === "past_due";
  const ended = expired || facts.state === "grace" || facts.state === "trial_ended";
  const progress = facts.trialProgress;
  const end = trial ? facts.trialEndsAt : facts.graceUntil;
  const days =
    trial && end && Number.isFinite(Date.parse(end))
      ? Math.max(0, Math.ceil((Date.parse(end) - Date.now()) / 86400000))
      : trial &&
          progress &&
          Number.isInteger(progress.day) &&
          Number.isInteger(progress.total) &&
          progress.day > 0 &&
          progress.day <= progress.total
        ? progress.total - progress.day + 1
        : null;
  const state = trial ? t("trial") : overdue ? t("overdue") : ended ? t("trialEnded") : undefined;
  const value = plan ?? state;
  if (!value) return null;
  const date =
    days !== null
      ? t("trialLeft", { count: days })
      : end && Number.isFinite(Date.parse(end))
        ? t("ends", { date: dateStamp(new Date(end), timeZone, locale) })
        : undefined;
  return {
    value,
    detail: [plan && interval, plan && state, date].filter(Boolean).join(" · ") || undefined,
    hot: overdue || ended,
    whole: days === null && date !== undefined,
  };
}
