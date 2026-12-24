"use client";

/**
 * THE WEB'S DOORS OF SETTINGS' SECTIONS, named once for the page's life: what only this host can hand a section of
 * the mail's Settings (`MailPaneParts`). The mail entry makes the sections' registrations itself; a host hands its
 * doors, as hooks, and nothing else.
 *
 * THE MAILBOXES SECTION: the second factor's dialog over the web's step-up door, for the presses the server asks it
 * for (a removal, an erasure, organizing here); the web has no calendar's half of a mailbox.
 *
 * THE ACCOUNT SECTION, the way out: who is signed in, sign this browser out, the way to the page that deletes the
 * account, and the way back to a live session (the session's door, `account-door.ts`); the password form's door
 * (`password-door.ts`) and the second factor's dialog over the web's step-up door, as the join page hands its form
 * the factor. The sentences of a sign-out that stayed are the pane's own.
 */
import { confirmedAccountForScope } from "@ohmail/app/host";
import { mirrorOwnerOf } from "@ohmail/app-logic/session/sync-scheduler";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { PaneBodyProps } from "@ohmail/app/settings";
import { BrowserFoldersPane, BrowserNotificationsPane, BrowserSignaturesPane } from "./browser-settings-panes";
import { BrowserSettingsAbove } from "./browser-settings-panes";
import { WebRulesPane } from "./WebRulesPane";
import { devices, account, accessStorage, factorsFor, onReuseFeed, accessAiCredits, accessFeedFor, onAccessFeed } from "../../api-client";
import { useConsent } from "@ohmail/app-logic/consent";
import { useFrame } from "@ohmail/app/frame";
import { useWriting } from "@ohmail/app/write";
import { QrCode } from "../../shell/QrCode";
import { useMailState } from "@ohmail/app-logic/mail-state";
import { liveMailboxes } from "@ohmail/app-logic/mail-state/mail-state";
import { useProfileImportState } from "@ohmail/app/profile-import";
import { SavedProfileSection } from "../../shell/ProfileImportCard";
import { WebTagsPane } from "./WebTagsPane";
import { WebGeneralPane } from "./WebGeneralPane";
import { AwaySettings } from "@ohmail/app/settings/away";
import { BrowserGeneralSettings, usePlanLine, useSecurityLine } from "@ohmail/app/settings/browser";
import { ScreenerPane } from "@ohmail/app/settings/screener";
import { aiChoiceOf } from "./ai-choice";
import { AiPane, useAiBudgetSummary, useAiChoiceSummary, useAiSummary } from "@ohmail/app/settings/ai";
import { useDevicesDoor, useDevicesWatch } from "./devices-door";
import { useStorageDoor } from "./storage-door";
import { useInvitesDoor } from "./invites-door";
import { useSecurityDoor } from "./security-door";
import { NONE } from "@ohmail/app/host";
import { NO_PANE_PARTS, type MailPaneParts } from "@ohmail/app/mail";
import type { AccountDoor, GatedAsk } from "@ohmail/app/account";
import { useAccountDoor } from "./account-door";
import { usePasswordDoor } from "./password-door";
import { StepUp } from "./StepUp";
import { captureFaceOwner, webRecover } from "./web-supplies";
import { lazyView } from "@ohmail/app/frame";

const AiSection = lazyView(async () => {
  const [section] = await Promise.all([import("./AiSection"), AiPane.preload()]);
  return { default: section.AiSection };
});
const AboutSection = lazyView(() => import("./AboutSection").then((m) => ({ default: m.AboutSection })));
const HelpContactPane = lazyView(() => import("./HelpContactPane").then((m) => ({ default: m.HelpContactPane })));
const WebScreenerPane = lazyView(async () => {
  const [section] = await Promise.all([import("./WebScreenerPane"), ScreenerPane.preload()]);
  return { default: section.WebScreenerPane };
});

/** The way to the sign-in page: the host's own way back to a live session. */
const toSignIn = (): void => webRecover("signIn");

/** The web's session door of the Account section: one door for the page's life. */
function useWebAccountDoor(): AccountDoor {
  return useAccountDoor(toSignIn);
}

function useSettingsOwner(): string | null {
  return confirmedAccountForScope(useFrame().host);
}

function useWebAccess() {
  const owner = useSettingsOwner();
  return useSyncExternalStore(onAccessFeed, () => accessFeedFor(owner), () => null)?.answer;
}

function useWebBillingSummary() {
  const access = useWebAccess();
  const offer=accessStorage(access)?.offer;
  return usePlanLine({self:useFrame().host.capabilities.service==="self",plan:offer?.current?.plan,interval:offer?.interval,...(access?.metered?{...access.lifecycle,trialProgress:access.trialProgress}:{})});
}

function useWebSecuritySummary(){
 const owner=useSettingsOwner();
 return useSecurityLine(useSyncExternalStore(onReuseFeed,()=>factorsFor(owner),()=>undefined));
}

function useWebMailboxLimit() {
  const access = useWebAccess();
  return access?.metered ? access.mailboxes : null;
}

function useWebStorageDoor() {
  const { host } = useFrame();
  return useStorageDoor(mirrorOwnerOf(host.engine) ?? host.session.scope, confirmedAccountForScope(host));
}

function useWebDevicesDoor() {
  return useDevicesDoor(useSettingsOwner());
}

function useWebInvitesDoor() {
  return useInvitesDoor(useSettingsOwner());
}

function useWebSecurityDoor() {
  return useSecurityDoor(useSettingsOwner());
}

function SettingsFactor(ask: GatedAsk) {
  return <StepUp {...ask} expectedOwner={useSettingsOwner()} />;
}

const factor = (ask: GatedAsk) => <SettingsFactor {...ask} />;
const qr = (value: string, label: string) => <QrCode value={value} ariaLabel={label} />;

function WebAboutPane() {
  return <AboutSection owner={useSettingsOwner()} />;
}
WebAboutPane.preload = AboutSection.preload;

function WebSubscriptionPane({ sheet }: Pick<PaneBodyProps, "sheet">) {
  const { subscription } = useFrame().host.features;
  return subscription === NONE ? sheet?.(null) ?? null : subscription.render(sheet);
}

function useWebAiSummary() {
  const access = useWebAccess();
  const owner = useSettingsOwner();
  const self = useFrame().host.capabilities.service === "self";
  const credits = useAiBudgetSummary(accessAiCredits(access));
  // On an own server the access answer allows AI to everybody: the switch and the model are asked for themselves.
  const own = useAiChoiceSummary(self && owner !== null ? aiChoiceOf(owner) : null);
  const allowed = useAiSummary(access?.metered ? access.aiEnabled ?? null : null);
  return credits ?? (self ? own : allowed);
}

function useUsageAccess() {
  const owner = useSettingsOwner();
  const fallback = useWebAccess();
  const [read, setRead] = useState<{ owner: string; answer: Awaited<ReturnType<typeof account.usage>> }>();
  useEffect(() => {
    let current = true;
    if (owner) void account.usage(owner).then(answer => {
      if (current) setRead({ owner, answer });
    }).catch(() => {});
    return () => { current = false; };
  }, [owner]);
  return read && read.owner === owner ? read.answer : fallback;
}

function WebAiPane() {
  const { commands, host } = useFrame();
  const access = useUsageAccess();
  const credits = accessAiCredits(access);
  const owner = useSettingsOwner();
  const { draftReplies, setDraftReplies } = useConsent();
  return <AiSection owner={owner} key={owner} usage={access?.aiUsage} credits={credits}
    toPlans={host.features.subscription === NONE ? undefined : () => commands.go({ place: "settings", sub: "billing" })}
    draftReplies={
    draftReplies !== null && setDraftReplies ? { enabled: draftReplies, set: setDraftReplies } : undefined
  } />;
}
WebAiPane.preload = AiSection.preload;

export function WebSettingsAbove({ children }: { readonly children: ReactNode }) {
  const { route, commands } = useFrame();
  useEffect(() => {
    // Saved Away links and the desktop browser door name the section in the query.
    const url = new URL(window.location.href);
    const sub = url.searchParams.get("settings");
    if (route.sub !== null || url.hash !== "#/settings" || (sub !== "away" && sub !== "devices")) return;
    commands.go({ place: "settings", sub }, { replace: true });
    if (window.location.hash === `#/settings/${sub}`) {
      url.hash = window.location.hash;
      url.searchParams.delete("settings");
      window.history.replaceState(window.history.state, "", url);
    }
  }, [commands, route.sub]);
  return <BrowserSettingsAbove>{children}</BrowserSettingsAbove>;
}

function WebHelpPane({ sheet }: Pick<PaneBodyProps, "sheet">) {
  const { host } = useFrame();
  const { writeSupport } = useWriting();
  const { mailboxes } = useMailState();
  const { version, commit, mailtoLeaves } = host.device.build;
  return (
    <HelpContactPane
      host={{ surface: "web", version, commit, mailtoLeaves, accountId: confirmedAccountForScope(host) }}
      sheet={sheet}
      mailboxes={liveMailboxes(mailboxes)}
      onWrite={host.features.places.write === NONE ? null : writeSupport ?? null}
    />
  );
}
WebHelpPane.preload = HelpContactPane.preload;

export const WEB_PANE_PARTS: MailPaneParts = {
  ...NO_PANE_PARTS,
  general: Object.assign(() => <WebGeneralPane captureOwner={captureFaceOwner} />, { preload: BrowserGeneralSettings.preload }),
  about: WebAboutPane,
  ai: WebAiPane,
  useAiUsage: () => useUsageAccess()?.aiUsage,
  useAiSummary: useWebAiSummary,
  billing: WebSubscriptionPane,
  billingHasFoot: true,
  useBillingSummary: useWebBillingSummary,
  help: WebHelpPane,
  rules: WebRulesPane,
  folders: BrowserFoldersPane,
  tags: WebTagsPane,
  screener: WebScreenerPane,
  notifications: BrowserNotificationsPane,
  signatures: BrowserSignaturesPane,
  mailboxes: { factor, calendar: NONE, savedSettings: SavedMailboxSettings, useLimit: useWebMailboxLimit },
  away: AwaySettings,
  devices: { readSessions: async owner => (await devices.list(owner)).items, useDoor: useWebDevicesDoor, useWatch: useDevicesWatch, factor, qr },
  storage: { useDoor: useWebStorageDoor, factor },
  invites: { useDoor: useWebInvitesDoor, factor, qr },
  useSecuritySummary: useWebSecuritySummary,
  security: { useDoor: useWebSecurityDoor, factor },
  account: {
    useDoor: useWebAccountDoor,
    password: { useDoor: usePasswordDoor, factor },
  },
};

function SavedMailboxSettings() {
  const state = useProfileImportState();
  const { host } = useFrame();
  const wire = host.wires.profileImport;
  if (state === null || wire === NONE || state.declined.length + state.unkept.length === 0) return null;
  return <SavedProfileSection rows={state.declined} unkept={state.unkept} actions={state.saved} />;
}
