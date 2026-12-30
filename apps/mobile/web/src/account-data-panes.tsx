import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { DRAFT_REPLY_COST_CREDITS } from "@ohmail/app-logic/writing/draft-reply";
import { useConsent } from "@ohmail/app-logic/consent/consent-row";
import { TrialProgress } from "@ohmail/app/account/subscription";
import { StorageExplanation, StorageInfo } from "@ohmail/app/account/storage";
import { NONE, type AwayWire } from "@ohmail/app/host";
import type { MailPaneParts } from "@ohmail/app/mail";
import { usePlanLine } from "@ohmail/app/settings";
import { AiPane, aiChoiceOver, aiCreditsOf, useAiBudgetSummary, useAiChoiceSummary, useAiSummary, useAiDoor, type AiDoor } from "@ohmail/app/settings/ai";
import { PhoneAwaySettings } from "@ohmail/app/settings/away";
import { useLocale, useText, useTimeZone } from "@ohmail/app/text";
import { design, Empty, Tag } from "@ohmail/ui/base";
import { formatFileSize } from "@ohmail/ui/file-size";
import { FigureLine, FigureTable, ScaleBar, SettingLine, SettingNote, SettingsSheet } from "@ohmail/ui/mail";
import type { ShellConfig } from "../../src/shell/bridge-kinds";
import { dayStamp } from "../../src/ui/day-stamp";
import { accountFetch } from "./account-fetch";
import type { Bridge } from "./bridge";

type Request = ReturnType<typeof accountFetch>;
type AccountData = {
  metered: boolean;
  access?: "open" | "refused";
  aiUsage?: import("@ohmail/wire").MonthlyAiUsage;
  aiCredits?: unknown;
  aiEnabled?: boolean;
  trialProgress?: { day: number; total: number };
  lifecycle?: { state: keyof typeof STATE; trialEndsAt?: string | null };
  storage?: StorageUsage;
};

type StorageUsage = {
  usedBytes: number;
  limitBytes: number;
  card?: "near" | "full" | "drop" | null;
  withheldOnArrival?: number;
  emptyingNow?: boolean;
  offer?: { interval?: string; current?: { plan?: "solo" | "plus" | "pro" | null } };
  planLimitBytes?: number;
  limitReason?: "trial" | "held" | "plan";
  mailboxes?: Array<{ id: string; usedBytes: number; letters: number; expectedBytes: number }>;
};
type StorageMailbox = { id: string; address: string; displayName?: string | null };
const HUES = Object.values(design.tagHues);

const STATE = {
  active: "active", trialing: "trial", grace: "trialEnded", past_due: "overdue", closed: "closed", erased: "closed",
} as const;
const PLAN = { solo: "Solo", plus: "Plus", pro: "Pro" } as const;

function useRead<T>(read?: (signal: AbortSignal) => Promise<T>) {
  const [answer, setAnswer] = useState<T | "failed" | null>(null);
  useEffect(() => {
    if (!read) return;
    const abort = new AbortController();
    void read(abort.signal).then(
      (value) => { if (!abort.signal.aborted) setAnswer(value); },
      () => { if (!abort.signal.aborted) setAnswer("failed"); },
    );
    return () => abort.abort();
  }, [read]);
  return answer;
}

export function PhoneNoAccount({ label = "noAccount" }: { label?: string }) {
  const t = useText("phoneSettings");
  return <SettingsSheet><Empty label={t(label)} /></SettingsSheet>;
}

function PhoneAi({ choice, readAccess, managed }: {
  choice: ReturnType<typeof aiChoiceOver>["door"];
  readAccess: (signal: AbortSignal) => Promise<AccountData>;
  managed: boolean;
}) {
  const refusal = useText("viewError");
  const aiRefusal = useText("aiRefusal");
  const { draftReplies, setDraftReplies } = useConsent();
  const access = useRead(readAccess);
  const door = useMemo<AiDoor>(() => ({ ...choice, messageFor: () => refusal("tryAgain") }), [choice, refusal]);
  const { model, saveDraft } = useAiDoor(door);

  const credits = access && access !== "failed" && access.metered && access.access === "open"
    ? aiCreditsOf(access.aiCredits, access.lifecycle) : null;
  return <AiPane
    phone
    usage={access && access !== "failed" ? access.aiUsage : undefined}
    model={model}
    noModelSaid={aiRefusal("noModel")}
    cloudModel={managed && model.enabled === true && model.problem === null}
    credits={credits && { ...credits, draftCost: credits.draftCost ?? DRAFT_REPLY_COST_CREDITS }}
    draftReplies={draftReplies !== null && setDraftReplies
      ? { enabled: draftReplies, toggle: (next) => saveDraft(() => setDraftReplies(next)) } : undefined}
  />;
}

function Usage({ usage, roster, manageOnWeb }: { usage: StorageUsage; roster: StorageMailbox[]; manageOnWeb: boolean }) {
  const t = useText("settings");
  const locale = useLocale();
  const size = (bytes: number) => formatFileSize(bytes, locale);
  const number = new Intl.NumberFormat(locale);
  const shares = usage.mailboxes ?? [];
  const rows = shares.flatMap((row, index) => {
    const mailbox = roster.find(({ id }) => id === row.id);
    if (!mailbox || ![row.usedBytes, row.letters, row.expectedBytes].every((n) => Number.isSafeInteger(n) && n >= 0)) return [];
    return [{
      id: row.id, name: mailbox.displayName?.trim() || mailbox.address, hue: HUES[index % HUES.length],
      figures: [number.format(row.letters), size(row.usedBytes), size(row.expectedBytes)],
      bytes: row.usedBytes, letters: row.letters, expected: row.expectedBytes,
    }];
  });
  const used = size(usage.usedBytes);
  const limit = size(usage.limitBytes);
  const scale = Math.max(usage.usedBytes, usage.limitBytes);
  const counted = rows.reduce((sum, row) => sum + row.bytes, 0);
  const next = rows.reduce((totals, row) => ({ letters: totals.letters + row.letters, expected: totals.expected + row.expected }), { letters: 0, expected: 0 });
  const total = rows.length > 0 && rows.length === shares.length && counted === usage.usedBytes;
  const share = (bytes: number) => 100 * bytes / scale;
  const parts = rows.map(({ bytes, hue }) => ({ share: share(bytes), hue }));
  return <>
  <SettingsSheet>
    <FigureLine figure={used} info={<StorageInfo />} of={t(usage.limitReason === "trial" ? "storageFigureTrial" : "storageFigureOf", { limit })} />
    <ScaleBar label={t("storageOf", { used, limit })}
      parts={[...parts, { share: share(Math.max(0, usage.usedBytes - counted)) }]}
      marks={[{ at: share(usage.limitBytes) }]}
      scale={[{ label: t("storageScaleStart") }, { label: size(scale) }]}
    />
    {rows.length ? <FigureTable label={t("mailboxes")}
      columns={["storageColMailbox", "storageColLetters", "storageColKept", "storageColExpected"].map((key) => t(key))}
      rows={rows}
      sum={total ? { name: t("storageTotal"), figures: [number.format(next.letters), used, size(next.expected)] } : undefined}
    /> : null}
  </SettingsSheet>
  {(usage.card === "full" || usage.emptyingNow || usage.usedBytes >= usage.limitBytes) ? <SettingsSheet title={t("storageCardFull")}>
    <SettingNote>{t((usage.withheldOnArrival ?? 0) > 0 ? "storageCardNotKept" : "storageCardKeptOlder")}</SettingNote>
    {manageOnWeb ? <SettingNote>{t("storageManageAtSite")}</SettingNote> : null}
  </SettingsSheet> : null}
  <StorageExplanation t={t} plan={{ kind: "keeps", plan: usage.offer?.current?.plan ?? null,
    limit: size(usage.planLimitBytes ?? usage.limitBytes) }} />
  </>;
}

function AccountUsage({ read, readRoster, manageOnWeb = false }: {
  read: (signal: AbortSignal) => Promise<AccountData>;
  readRoster?: (signal: AbortSignal) => Promise<StorageMailbox[]>;
  manageOnWeb?: boolean;
}) {
  const t = useText("phoneSettings");
  const sub = useText("accountSubscription");
  const load = useText("viewError");
  const locale = useLocale();
  const zone = useTimeZone();
  const shared = useContext(AccessContext);
  const own = useRead(shared === undefined ? read : undefined);
  const access = shared === undefined ? own : shared;
  const roster = useRead(readRoster);
  if (access === "failed" || access === null) {
    return <SettingsSheet><SettingNote warn={access === "failed"} busy={access === null}>
      {access === "failed" ? load("loadFailed") : t("accountLoading")}
    </SettingNote></SettingsSheet>;
  }
  const usage = access.storage;
  if (readRoster) {
    if (!usage || !Number.isSafeInteger(usage.usedBytes) || usage.usedBytes < 0 ||
      !Number.isSafeInteger(usage.limitBytes) || usage.limitBytes <= 0) {
      return <PhoneNoAccount label="storageEmpty" />;
    }
    return <Usage usage={usage} roster={Array.isArray(roster) ? roster : []} manageOnWeb={manageOnWeb} />;
  }
  if (!access.metered) return <PhoneNoAccount label="subscriptionEmpty" />;
  const plan = usage?.offer?.current?.plan;
  const status = access.lifecycle ? STATE[access.lifecycle.state] : undefined;
  const trial = access.lifecycle?.state === "trialing";
  const trialEnd = trial ? access.lifecycle?.trialEndsAt : null;
  const progress = trial && access.trialProgress;
  const hasProgress = progress && Number.isSafeInteger(progress.day) && Number.isSafeInteger(progress.total) &&
    progress.day >= 1 && progress.day <= progress.total;
  return <SettingsSheet
    title={plan && PLAN[plan] ? PLAN[plan] : sub(plan === null ? "noPlan" : "notRead")}
    aside={<Tag>{sub(status ?? "notRead")}</Tag>}
  >
    {hasProgress ? <TrialProgress progress={progress} phone /> : null}
    {trialEnd && Number.isFinite(Date.parse(trialEnd))
      ? <SettingLine label={sub("trialEnds")} value={dayStamp(trialEnd, locale, zone, "weekday").replace(",", "")} wrapValue />
      : null}
  </SettingsSheet>;
}

export const hasHostedAccount = (setting: ShellConfig["setting"]) => setting === "managed" || setting === "selfHosted";

export function phoneAwayWire(request: Request): AwayWire {
  return {
    state: () => request("/away-responder"),
    save: (draft) => request("/away-responder", "PUT", draft),
  };
}

function OrganizerNote({ bridge }: { bridge: Bridge }) {
  const [notes, setNotes] = useState<readonly string[]>([]);
  useEffect(() => {
    let current: AbortController | undefined;
    const read = () => {
      current?.abort();
      const { signal } = current = new AbortController();
      void bridge.request("phone.organize", { do: "read" }, { signal }).then(({ rows }) => {
        if (!signal.aborted) setNotes(rows.filter((row) => row.tag === "reader").flatMap((row) => row.notes));
      }, () => { if (!signal.aborted) setNotes([]); });
    };
    read();
    const off = bridge.on((event) => {
      if (event.type === "organizerChanged" || (event.type === "wake" && event.why === "foreground")) read();
    });
    return () => { off(); current?.abort(); };
  }, [bridge]);
  return notes.length ? <SettingsSheet>{notes.map((note) => <SettingNote key={note}>{note}</SettingNote>)}</SettingsSheet> : null;
}

const AccessContext = createContext<AccountData | null | "failed" | undefined>(undefined);

function useAccessFacts() {
  const answer = useContext(AccessContext);
  return answer === "failed" ? null : answer;
}

function usePhoneBillingSummary(setting: ShellConfig["setting"]) {
  const access = useAccessFacts();
  const offer = access?.storage?.offer;
  return usePlanLine({
    self: setting === "selfHosted", plan: offer?.current?.plan, interval: offer?.interval,
    ...access?.lifecycle, trialProgress: access?.trialProgress,
  });
}

function usePhoneAiSummary(own: ReturnType<typeof aiChoiceOver> | null) {
  const access = useAccessFacts();
  const choice = useAiChoiceSummary(own);
  const credits = useAiBudgetSummary(access?.metered && access.access === "open" ? aiCreditsOf(access.aiCredits, access.lifecycle) : null);
  const enabled = useAiSummary(access?.aiEnabled ?? null);
  return credits ?? (own ? choice : enabled);
}

function usePhoneStorageSummary() {
  const storage = useAccessFacts()?.storage;
  const locale = useLocale();
  const t = useText("settings");
  if (!storage || !Number.isSafeInteger(storage.usedBytes) || storage.usedBytes < 0 ||
      !Number.isSafeInteger(storage.limitBytes) || storage.limitBytes <= 0) return null;
  const share = Math.floor((storage.usedBytes / storage.limitBytes) * 100) / 100;
  return {
    // Never 100 while there is room, as the Storage pane reads it.
    value: new Intl.NumberFormat(locale, { style: "percent" }).format(storage.usedBytes < storage.limitBytes ? Math.min(share, 0.99) : share),
    detail: t("storageOf", { used: formatFileSize(storage.usedBytes, locale), limit: formatFileSize(storage.limitBytes, locale) }),
  };
}

export function accountDataPanes(
  bridge: Bridge, { scope, setting }: Pick<ShellConfig, "scope" | "setting">,
): Pick<MailPaneParts, "useAiUsage" | "ai" | "away" | "billing" | "storage" | "useAiSummary" | "useStorageSummary" | "useBillingSummary"> & { Above: (props: { children: ReactNode }) => ReactNode } {
  const request = accountFetch(bridge, scope);
  const hosted = hasHostedAccount(setting);
  const read = (signal: AbortSignal) => request<AccountData>("/account/access", "GET", undefined, signal);
  const usage = (signal: AbortSignal) => request<AccountData>("/account/access?aiUsage=1", "GET", undefined, signal);
  const roster = async (signal: AbortSignal) =>
    (await request<{ items: StorageMailbox[] }>("/mailboxes", "GET", undefined, signal)).items;
  const ai = aiChoiceOver({
    read: async () => (await request<{ aiEnabled: boolean }>("/account/ai")).aiEnabled,
    set: async (next) => (await request<{ aiEnabled: boolean }>("/account/ai", "PATCH", { aiEnabled: next })).aiEnabled,
    model: async () => setting === "managed"
      ? null : (await request<{ features?: { ai?: boolean } }>("/hello")).features?.ai ?? null,
  });
  return {
    Above: function PhoneSettingsAbove({ children }) {
      const access = useRead(hosted ? read : undefined);
      return <AccessContext.Provider value={access}>{children}</AccessContext.Provider>;
    },
    useBillingSummary: () => usePhoneBillingSummary(setting),
    useStorageSummary: usePhoneStorageSummary,
    useAiSummary: () => usePhoneAiSummary(setting === "selfHosted" ? ai : null),
    useAiUsage: function usePhoneUsage() {
      const access = useRead(hosted ? usage : undefined);
      return access && access !== "failed" ? access.aiUsage : undefined;
    },
    ai: hosted ? () => <PhoneAi choice={ai.door} readAccess={usage} managed={setting === "managed"} /> : NONE,
    away: () => <><PhoneAwaySettings />{setting === "standalone" ? <OrganizerNote bridge={bridge} /> : null}</>,
    billing: hosted ? () => <AccountUsage read={read} /> : NONE,
    storage: hosted ? () => <AccountUsage read={read} readRoster={roster} manageOnWeb={setting === "managed"} /> : NONE,
  };
}
