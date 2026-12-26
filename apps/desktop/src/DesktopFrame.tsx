import type { ReserveWindow } from "@ohmail/app/frame";
import { closeSecondaryWindow, focusSecondaryComposer, openSecondaryWindow, titleSecondaryWindow } from "./native.js";
import type { CloudSessionWire } from "./cloud-session.js";
/**
 * THE DESKTOP WINDOW'S FRAME: the host built from the door in force, and the mail's places in it over the mail
 * ground. Every entry renders the node the window drew for that door, and nothing under any further condition the
 * mount had (`status`, the first run standing). Everything is memoized on its parts, so a poll of the gate that
 * changes nothing hands the frame the same record (`todays-host-is-stable.test.tsx`).
 *
 * WHAT THE WINDOW HANDS OF ITS OWN: the reader over the letter's renderer, and the hosted Account section's
 * native action for opening the browser.
 */
import {
  BrowserGeneralSettings, BrowserSettingsAbove,
  BrowserFoldersPane, BrowserNotificationsPane, BrowserRulesPane, BrowserSignaturesPane, BrowserTagsPane,
  useScreenerLearningSettings, useScreenerWindowSetting, useSuggestionSettings, useUnsubscribeSetting,
} from "@ohmail/app/settings/browser";
import { useDeviceLine, usePlanLine, SessionFactors, type DeviceLabel, type FactorFacts, type PlanFacts, type PaneBodyProps } from "@ohmail/app/settings";
import { ScreenerPane, useFiledLetters } from "@ohmail/app/settings/screener";
import { calendarNoticeFragment, fragmentOf, SearchIndexProgress, useFrame, useStandingNotice, type AccountStanding, type FrameNotice } from "@ohmail/app/frame";
import { type WayOutDoor, type WayOutSection } from "@ohmail/app/account/way-out";
import { calendar as calendarEntry, calendarNoticePlace } from "@ohmail/app/calendar";
import { NO_PANE_PARTS } from "@ohmail/app/mail";
import { AwaySettings, awayFeedOver, useAwayNotice } from "@ohmail/app/settings/away";
import { calendarPortOf, type CalendarPort } from "@ohmail/app-logic/calendar";
import { calendarSetupPortOf } from "@ohmail/app-logic/calendar/setup";
import { readerZone } from "@ohmail/app-logic/reader";
import { useConsent } from "@ohmail/app-logic/consent";
import { useText } from "@ohmail/app/text";
import { Dialog } from "@ohmail/ui/base";
import { useMailState } from "@ohmail/app-logic/mail-state";
import { liveMailboxes } from "@ohmail/app-logic/mail-state/mail-state";
import { useWriting } from "@ohmail/app/write";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { autoFiledVia, screeningVia, seedReviewVia, connectWireOver, NONE, type FeatureEntry, type HostConnectionState, type HostDevice, type Signal } from "@ohmail/app/host";
import {
  BrowserHelpContactPane, browserMailParts, browserOpenLink, browserReaderVia, MAILBOXES_NOTICES, MailFrame, useBrowserMail,
} from "../../webapp/app/shell/browser-mail";
import type { FirstRunHost } from "@ohmail/app-logic/doors/first-run-host";
import type { LiveBodyWire } from "@ohmail/app-logic/reading/live-body";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import type { OhmailEngine } from "@ohmail/client-engine";
import {
  desktopDroppedFilesEnabled, isWithheldFileDrop, looksLikeWithheldFileDrag, takeDroppedFiles,
} from "@ohmail/app-logic/write/dropped-files";
import { desktopFileShell } from "../../webapp/app/shell/open-attachment";
import { cloudSuggestWire } from "./cloud-suggest.js";
import { useWindowReturn } from "./window-return.js";
import { HostedScreenerPane, useHostedPreference } from "../../webapp/app/screening/hosted-screener";
import { readSearchBy } from "@ohmail/app-logic/search";
import { bridgeFetch, retryingBridgeFetch, desktopCalendarSetup, desktopCalendarWrites, readDesktopCalendarSettings, type EngineStatus } from "./bridge-fetch.js";
import { BUILD_SHA, BUILD_VERSION } from "./build-id.js";
import { useDefaultMailNotice } from "./DesktopDefaultMail.js";
import { AiPane, useAiBudgetSummary, type AiCredits } from "@ohmail/app/settings/ai";
import { DesktopAiAccount, useDesktopUsage } from "./DesktopAiAccount.js";
import type { MailboxOperations } from "@ohmail/app/mailboxes";
import { indexingPercent, readMirrorFreshness, readSearchIndexVia } from "./mirror-readings.js";
import { ownModelAutoSuggest } from "./local-auto-suggest.js";
import { DesktopScreening, DesktopUnsubscribeSettings, ScreeningOffline } from "./DesktopScreening.js";
import { AiProviderForm } from "./DesktopAiSettings.js";
import { desktopStatusSummary, DesktopSettings } from "./DesktopSettings.js";
import { DesktopWebSection } from "./DesktopWebSection.js";
import { DesktopStorageNotice } from "./DesktopStorageNotice.js";
import { useDesktopStorageDoor, type DesktopStorageInput, type StorageFacts, DesktopSubscription } from "./DesktopSubscription.js";
import { useAppLocale } from "./DesktopLocale.js";
import { DOOR_COPY } from "./door-copy.js";
import { accountDoorFor, awayDoorFor, flavorOf, isManagedDoor, selfHostedServerOf, type HostedSession } from "./doors.js";
import { desktopHost } from "./host-contract.js";
import type { LinkSlot } from "./link-in.js";
import { awayOverBridge } from "./local-away.js";
import { LocalSuggest, type LocalSuggestProps } from "./local-suggest.js";
import type { LocalAiStatus } from "./local-ai.js";
import { consentOverBridge, consentOverBridgeStandalone } from "./local-consent.js";
import { draftReplyOverBridgeFor } from "./local-draft-reply.js";
import { gapLettersOverBridge } from "./local-gap-letters.js";
import { localImageDoor } from "./local-images.js";
import { trashOverBridge } from "./local-trash.js";
import { junkOverBridge } from "./local-junk.js";
import { invitationAnswerOverBridge } from "./local-invitation-answer.js";
import { readMailboxFacts, readSearchMailboxTotal } from "./local-mailbox-facts.js";
import { desktopMailboxWire } from "./local-mailboxes-wire.js";
import { olderBodyOverBridge } from "./local-older-body.js";
import { organizerNoticeOverBridge } from "./local-organizer-notice.js";
import { profileImportOverBridge } from "./local-profile-import.js";
import { desktopEmitterFor } from "./notice-emitter.js";
import { openServerSettings, openServerSetup, openWeb, watchNoticeOpening, type ServerSettingsPane } from "./native.js";
import { desktopNotificationHost, desktopNotificationPreferences } from "./notify-host.js";
import { reuseSweepsOverBridge } from "./reuse-sweeps-wire.js";
import type { ReuseSweepLine } from "../../webapp/app/shell/reuse-sweeps";
import { useRecheckWhileShown, useSweepsAnswer, useSweepsFrameNotice } from "../../webapp/app/shell/ReuseSweepNotice";
import { lazyView } from "@ohmail/app/frame";
import { DesktopPairingDevices } from "./desktop-devices-door.js";

const DesktopAbout = lazyView(() => import("./DesktopAbout.js").then((m) => ({ default: m.DesktopAbout })));
const DesktopMailboxes = lazyView(() => import("./DesktopMailboxes.js").then((m) => ({ default: m.DesktopMailboxes })));

export interface DesktopFrameProps {
  engine: OhmailEngine;
  status: EngineStatus;
  session: HostedSession;
  /** The hosted session was refused and the window's card says so. */
  sessionRefused: boolean;
  hostedConnection?: CloudSessionWire | null;
  hostedCheckedAt?: number | null;
  hostedAddress?: string | null;
  hostedDisplayName?: string | null;
  sealFailed: boolean;
  paired: boolean;
  hostLabel: string | null;
  freshness: { state: "unknown" | "stale" | "current"; asOf: string | null } | null;
  account: string | null;
  storage: StorageFacts | null;
  aiCredits?: AiCredits | null;
  mayLinkOut: boolean;
  lifecycleState?: string | null;
  factors?: FactorFacts;
  planFacts?: PlanFacts;
  /** The service serves a page for the account's subscription. */
  manageOffered: boolean;
  withdrawManage: () => void;
  rereadAccess: () => void;
  reuseSweeps: readonly ReuseSweepLine[];
  /** Reads the hosted session again: OK in another window ends the sweeps' notice here too. */
  recheckSweeps: () => Promise<unknown>;
  ai: LocalAiStatus | null;
  setAi: (ai: LocalAiStatus | null) => void;
  onStatus: Parameters<typeof DesktopSettings>[0]["onStatus"];
  openOverlay: (overlay: "doors" | "cloud" | "host") => void;
  takeOver: () => void;
  /** The first-run stage stands: the default-mail ask waits behind it. */
  firstRunOpen: boolean;
  firstRun: FirstRunHost | undefined;
  takesMailLinks: boolean;
  companion?: boolean;
  scope: string;
  liveNoticeScope?: () => string | null;
  onUnread: (unread: number) => void;
  /** Load it now over the bridge (the gate's own door, where the deadline census reads it). */
  liveBody: LiveBodyWire;
  links: LinkSlot;
  connection: Signal<HostConnectionState | null>;
}

const reserveDesktopWindow: ReserveWindow = (target) => ({
  open: (files) => openSecondaryWindow(files && target.kind === "compose" ? { ...target, files: true } : target),
  cancel: () => {},
});

function DesktopAboutPane() {
  const about = useFrame().host.features.about;
  return about === NONE ? null : about.render();
}
DesktopAboutPane.preload = DesktopAbout.preload;

function DesktopHelpPane({ sheet }: Pick<PaneBodyProps, "sheet">) {
  const { host } = useFrame();
  const { writeSupport } = useWriting();
  const { mailboxes } = useMailState();
  const { version, commit, mailtoLeaves } = host.device.build;
  const accountId = host.capabilities.account === "inBrowser" && host.session.state === "live" ? host.session.account : null;
  return (
    <BrowserHelpContactPane
      host={{ surface: "desktop", version, commit, mailtoLeaves, accountId }}
      sheet={sheet}
      mailboxes={liveMailboxes(mailboxes)}
      onWrite={host.features.places.write === NONE ? null : writeSupport ?? null}
    />
  );
}

const DesktopInstallContext = createContext<Parameters<typeof DesktopSettings>[0] | null>(null);

function DesktopInstallPane() {
  const install = useContext(DesktopInstallContext);
  if (install === null) throw new Error("Desktop Settings requires a desktop install");
  return <DesktopSettings {...install} />;
}
DesktopInstallPane.preload = AiProviderForm.preload;

function useDesktopSummary() {
  const install = useContext(DesktopInstallContext);
  return install ? { value: desktopStatusSummary(install.status) } : null;
}

function DesktopScreenerPane() {
  const install = useContext(DesktopInstallContext);
  if (install === null) throw new Error("Screener Settings requires a desktop install");
  return (
    <>
      <DesktopScreening door={install.status.mode ?? null} />
      <DesktopUnsubscribeSettings />
    </>
  );
}

const NATIVE_PANE_PARTS = {
  ...NO_PANE_PARTS,
  about: DesktopAboutPane,
  help: DesktopHelpPane,
  desktop: DesktopInstallPane,
  useDesktopSummary,
  screener: DesktopScreenerPane,
};
/* The web's reader, its invitation answered over the bridge: this window has no Cloud client of its own. */
const DESKTOP_READER = browserReaderVia(invitationAnswerOverBridge);
const INSTALL_MAIL_PARTS = { ...browserMailParts(NATIVE_PANE_PARTS), reader: DESKTOP_READER };
const DesktopMailboxContext = createContext<Omit<Parameters<typeof DesktopMailboxes>[0], "capabilities" | "render"> | null>(null);

function DesktopMailboxOperations({ goToSetup, render }: MailboxOperations) {
  const mailboxes = useContext(DesktopMailboxContext);
  const { host } = useFrame();
  if (mailboxes === null) throw new Error("Mailboxes Settings requires a desktop door");
  return (
    <DesktopMailboxes
      key={JSON.stringify([mailboxes.scope, mailboxes.door, mailboxes.flavor, mailboxes.removalDoor?.version])}
      {...mailboxes}
      capabilities={host.capabilities}
      render={render}
      goToSetup={goToSetup}
    />
  );
}

function CalendarBrowserFactor({ line, onCancel }: { line?: string; onCancel: () => void }) {
  const t = useText("calsetup");
  const [failed, setFailed] = useState(false);
  return <Dialog
    open
    title={t("signin.factorBrowserTitle")}
    line={line}
    onClose={onCancel}
    cancel={{ label: t("back") }}
    confirm={{
      label: t("signin.factorBrowserOpen"),
      onPress: () => void openWeb("calendar").then(onCancel, () => setFailed(true)),
    }}
    {...(failed ? { said: { line: t("signin.factorBrowserFailed"), refused: true } } : {})}
  />;
}

const MAILBOXES_PARTS = { factor: NONE, calendar: NONE, operations: DesktopMailboxOperations } as const;
function DesktopAiPane() {
  const ai = useFrame().host.features.ai;
  return ai === NONE ? null : ai.render();
}
DesktopAiPane.preload = AiPane.preload;

/* The account's AI credits, for the AI entry in the Settings list: said the way the web's list and the panes say it. */
const DesktopAiCreditsContext = createContext<AiCredits | null | undefined>(null);
function useDesktopAiSummary() {
  return useAiBudgetSummary(useContext(DesktopAiCreditsContext));
}

const DesktopPlanContext = createContext<PlanFacts>({});
function useDesktopBillingSummary() {
  return usePlanLine({ ...useContext(DesktopPlanContext), self: useFrame().host.capabilities.service === "self" });
}
function useDesktopDevicesSummary() {
  const { host, route } = useFrame();
  const { account, mirrorAccount, scope, state } = host.session;
  const local = host.capabilities.pairing === "hostMode";
  const open = local && route.sub === "devices";
  const owner = local ? scope : state === "live" && account === mirrorAccount ? account : null;
  const [seen, setSeen] = useState<{owner: string; items: DeviceLabel[]} | null>(null);
  useEffect(() => {
    if (!owner || open) return;
    let current = true;
    void bridgeFetch("/devices").then(async response => {
      if (!response.ok) return;
      const { items } = await response.json();
      if (current && Array.isArray(items)) setSeen({owner, items});
    }).catch(() => {});
    return () => { current = false; };
  }, [owner, open]);
  return useDeviceLine(seen && seen.owner === owner ? seen.items : null);
}

function DesktopDevicesPane() {
  const { host } = useFrame();
  return host.capabilities.pairing === "hostMode" ? <DesktopPairingDevices /> : <BrowserDevicesPane />;
}
DesktopDevicesPane.preload = DesktopPairingDevices.preload;

function BrowserDevicesPane() {
  const { host } = useFrame();
  return <DesktopWebSection door={useDevicesBrowserDoor()} onServer={host.capabilities.service === "self"} />;
}

function DesktopBillingPane() {
  const subscription = useFrame().host.features.subscription;
  return subscription === NONE ? null : subscription.render();
}

const DesktopStorageContext = createContext<DesktopStorageInput | null>(null);

function useStorageDoor() {
  const input = useContext(DesktopStorageContext);
  if (!input) throw new Error("Storage requires the desktop access feed");
  return useDesktopStorageDoor(input);
}

function DesktopOwnSuggest(props: Omit<LocalSuggestProps, "onConfigure" | "permission">) {
  const { commands } = useFrame();
  const consent = useConsent();
  return <LocalSuggest
    {...props}
    permission={{ known: consent.suggestionConsentKnown, grant: consent.readSuggestionGrant }}
    onConfigure={() => commands.go({ place: "settings", sub: "desktop" })}
  />;
}

function DesktopScreeningPane() {
  const { host } = useFrame();
  return host.capabilities.account === "inBrowser" ? <AccountScreeningPane /> : <ComputerScreeningPane />;
}
DesktopScreeningPane.preload = ScreenerPane.preload;

function AccountScreeningPane() {
  const { ohbox, refresh, offline } = useHostedPreference();
  useWindowReturn(refresh);
  return <>
    {offline ? <ScreeningOffline /> : null}
    <HostedScreenerPane ohbox={ohbox} />
  </>;
}

function ComputerScreeningPane() {
  const { host } = useFrame();
  const { screener } = host.features;
  const filed = useFiledLetters(host.wires.autoFiled);
  const unsubscribe = useUnsubscribeSetting();
  const window = useScreenerWindowSetting();
  const learning = useScreenerLearningSettings();
  const suggestions = useSuggestionSettings(
    host.capabilities.suggest === "pressed",
    host.capabilities.service === "managed",
    host.capabilities.rulesMarked,
  );
  return screener === NONE ? null : <>
    {screener.render()}
    <ScreenerPane model={{
      ohbox: null, filed, ...suggestions, ownSuggest: null, window, unsubscribe, review: null, learning,
    }} />
  </>;
}

function DesktopGeneralPane() {
  return <BrowserGeneralSettings locale={useAppLocale()} />;
}
DesktopGeneralPane.preload = BrowserGeneralSettings.preload;

function DesktopSettingsAbove({ children }: { children: ReactNode }) {
  return <BrowserSettingsAbove preferences={desktopNotificationPreferences}>{children}</BrowserSettingsAbove>;
}

const DESKTOP_PANE_PARTS = {
  ...NATIVE_PANE_PARTS,
  mailboxes: MAILBOXES_PARTS,
  general: DesktopGeneralPane,
  notifications: BrowserNotificationsPane,
  rules: BrowserRulesPane,
  tags: BrowserTagsPane,
  folders: BrowserFoldersPane,
  signatures: BrowserSignaturesPane,
  away: AwaySettings,
  screener: DesktopScreeningPane,
  ai: DesktopAiPane,
  useAiSummary: useDesktopAiSummary,
  devices: DesktopDevicesPane,
  useDevicesSummary: useDesktopDevicesSummary,
  billing: DesktopBillingPane,
  useBillingSummary: useDesktopBillingSummary,
  storage: { useDoor: useStorageDoor, factor: () => null },
};
const DESKTOP_MAIL_PARTS = {
  ...browserMailParts(DESKTOP_PANE_PARTS),
  reader: DESKTOP_READER,
  settingsAbove: DesktopSettingsAbove,
};
const DesktopServerSettings = createContext<(section: ServerSettingsPane) => Promise<void>>(
  async () => { throw new Error("No server account is confirmed"); },
);

function browserDoorFor(section: WayOutSection) {
  const managed: WayOutDoor = { open: () => openWeb(section).then(() => true, () => false) };
  return function useBrowserDoor(): WayOutDoor {
    const openServer = useContext(DesktopServerSettings);
    const selfHosted = useMemo<WayOutDoor>(() => ({
      open: () => openServer(section).then(() => true, () => false),
    }), [openServer]);
    return useFrame().host.capabilities.service === "self" ? selfHosted : managed;
  };
}

const useAccountBrowserDoor = browserDoorFor("account");
const useSecurityBrowserDoor = browserDoorFor("security");
const useDevicesBrowserDoor = browserDoorFor("devices");
const HOSTED_MAIL_PARTS = {
  ...DESKTOP_MAIL_PARTS,
  paneParts: {
    ...DESKTOP_PANE_PARTS,
    useAiUsage: () => useDesktopUsage()?.usage,
    account: { useBrowserDoor: useAccountBrowserDoor },
    security: { useBrowserDoor: useSecurityBrowserDoor },
  },
};

const entry = (name: FeatureEntry["name"], node: ReactNode, notice?: FeatureEntry["notice"]): FeatureEntry =>
  ({ name, render: () => node, ...(notice ? { notice } : {}) });

const DESKTOP_REVIEW = seedReviewVia(bridgeFetch);
const DESKTOP_SCREENING = screeningVia(bridgeFetch);
const DESKTOP_AUTO_FILED = autoFiledVia(bridgeFetch);

const LOCAL_SEARCH = { by: "people", mailboxTotal: readSearchMailboxTotal } as const;
const REMOTE_SEARCH = { by: () => readSearchBy(bridgeFetch), mailboxTotal: readSearchMailboxTotal };

async function readIndexProgress() {
  const result = await readSearchIndexVia(retryingBridgeFetch);
  return result.state === "indexing" ? indexingPercent(result) : null;
}

export function DesktopFrame(p: DesktopFrameProps) {
  const { status, session, paired, hostLabel, freshness, storage, mayLinkOut } = p;
  const flavor = flavorOf(status);
  const server = selfHostedServerOf(status);
  const hostedAccount = accountDoorFor(status, session) !== null;
  const hasMailboxes = status.mode === "local" || status.mode === "cloud";
  const hasScreening = status.mode === "local" || (session === "live" && (hostedAccount || paired));
  /* What every browser host hands the frame for mail: made where the frame mounts, under the window's theme. */
  const frame = useBrowserMail(NONE, hostedAccount ? HOSTED_MAIL_PARTS : hasMailboxes ? DESKTOP_MAIL_PARTS : INSTALL_MAIL_PARTS);
  const onStatus = useStableCallback(p.onStatus);
  const openServerPane = useCallback(
    (pane: ServerSettingsPane) => openServerSettings(pane, status.cloudUrl, session === "live" ? p.account : null),
    [status.cloudUrl, session, p.account],
  );
  const resumeSetup = useCallback(() => {
    const open = status.cloudUrl && server !== null ? openServerSetup(status.cloudUrl) : openWeb("setup");
    void open.catch(() => undefined);
  }, [status.cloudUrl, server]);
  const offerSetup = hostedAccount && p.account !== null && !p.sessionRefused &&
    (server !== null || (flavor === "managed" && mayLinkOut));
  const openMailboxes = useCallback(() => openServerPane("mailboxes"), [openServerPane]);
  const openStorage = useCallback(() => openServerPane("storage"), [openServerPane]);
  const mailboxes = useMemo(() => {
    if (!hasMailboxes) return NONE;
    const out =
      paired ? NONE : server !== null ? openMailboxes
      : flavor === "managed" ? () => openWeb("mailboxes") : NONE;
    return desktopMailboxWire(status.mode === "local", out);
  }, [hasMailboxes, flavor, server, paired, status.mode, p.engine, p.scope, openMailboxes]);
  const mailboxHost = paired ? hostLabel ?? DOOR_COPY.doorHostName : null;
  const { localDoorVersion } = status;
  const removalDoor = useMemo(() => ({ active: false, version: localDoorVersion }), [
    p.engine, p.scope, status.mode, flavor, server, paired, localDoorVersion,
  ]);
  useLayoutEffect(() => {
    removalDoor.active = true;
    return () => { removalDoor.active = false; };
  }, [removalDoor]);
  const mailboxPane = useMemo(() => ({
    removalDoor,
    door: status.mode ?? null,
    host: mailboxHost,
    flavor,
    server,
    onShellStatus: onStatus,
    scope: p.scope,
  }), [status.mode, mailboxHost, flavor, server, onStatus, p.scope, removalDoor]);
  /* The language's controls this window's own provider stands, as the host contract takes them: one record while
     the language and its adoption stand. */
  const controls = useAppLocale();
  const settingsText = useText("settings");
  const drawnLocale = controls?.locale;
  const setLocale = controls?.setLocale;
  const adoptLocale = controls?.adoptLocale;
  const language = useMemo(
    (): HostDevice["language"] =>
      drawnLocale === undefined || adoptLocale === undefined ? NONE : {
        locale: drawnLocale, setLocale, adoptLocale, busy: controls?.busy,
        languageAria: settingsText("languageAria"), languageFailed: settingsText("languageFailed"),
      },
    [controls?.busy, drawnLocale, setLocale, adoptLocale, settingsText],
  );
  const openOverlay = useStableCallback(p.openOverlay);
  const takeOver = useStableCallback(p.takeOver);
  const setAi = useStableCallback(p.setAi);
  const withdrawManage = useStableCallback(p.withdrawManage);
  const rereadAccess = useStableCallback(p.rereadAccess);
  const recheckSweeps = useStableCallback(p.recheckSweeps);
  const sweepIds = p.reuseSweeps.map((s) => s.id).join(",");
  const sweeps = useMemo(() => p.reuseSweeps, [sweepIds]);
  const install = useMemo(() => ({
    status,
    session,
    sealFailed: p.sealFailed,
    connection: paired ? freshness : null,
    hostedConnection: p.hostedConnection ?? null,
    hostedCheckedAt: p.hostedCheckedAt ?? null,
    hostedAddress: p.hostedAddress ?? null,
    defaultMail: p.takesMailLinks,
    onStatus,
    onSwitchDoor: () => openOverlay("doors"),
    onSignIn: () => openOverlay("cloud"),
    onPairAgain: () => openOverlay("host"),
    onTakeOver: takeOver,
    onAiStatus: setAi,
  }), [status, session, p.sealFailed, paired, freshness, p.hostedConnection, p.hostedCheckedAt, p.hostedAddress, p.takesMailLinks, onStatus, openOverlay, takeOver, setAi]);

  const awayDoor = awayDoorFor(status, session);
  const awayFeed = useMemo(
    () => awayDoor === null ? null : awayFeedOver(awayOverBridge),
    [awayDoor, p.scope, p.account],
  );
  const features = useMemo(() => {
    return {
      account: entry("account", null),
      mailboxes: entry("mailboxes", null, function useMailboxNotices() {
        return [...MAILBOXES_NOTICES(), ...useAwayNotice(awayFeed)];
      }),
      ai: entry("ai", <DesktopAiAccount key={p.scope} credits={p.aiCredits} />),
      subscription: entry("subscription", <DesktopSubscription
        key={p.scope}
        onNowhere={withdrawManage}
        storageOffer={mayLinkOut ? storage?.offer : null}
        openStorage={server === null ? undefined : openStorage}
      />),
      storage: entry("storage", null),
      storageCard: entry("storageCard", storage ? <DesktopStorageNotice facts={storage} linksOut={mayLinkOut} reread={rereadAccess} openServer={server === null ? undefined : openStorage} /> : null),
      /* The account's standing (a failed payment, the day after a trial's end), as the web's tab says it; and
         the reuse sweeps the account's session read lists, acknowledged over the bridge: one notice. */
      accountStrip: entry("accountStrip", null, function useAccountStrip() {
        const standing = useAccountStanding(
          p.manageOffered ? { ...p.planFacts, state: p.lifecycleState } : null, mayLinkOut);
        const ended = useSweepsNotice(sweeps, recheckSweeps);
        return standing ? [standing, ...ended] : ended;
      }),
      security: entry("security", null),
      about: entry("about", <DesktopAbout status={status} />),
      desktop: entry("desktop", null),
      devices: entry("devices", null),
      defaultMail: entry("defaultMail", null),
      /* The one-time ask to open mail links: said in the frame's notice slot, beside the list; nothing while the first
         run stands. */
      stageCard: entry("stageCard", null, () => useDefaultMailNotice(!p.firstRunOpen)),
      screener: {
        ...entry("screener", <DesktopScreening door={status.mode ?? null} />),
        ...(status.mode === "local" ? {
          ownSuggest: (props: Pick<LocalSuggestProps, "senders" | "absorb">) => <DesktopOwnSuggest {...props} ai={p.ai} />,
        } : {}),
      },
      help: entry("help", null),
    };
    // The entries change with the door and what they draw; the callbacks above are stable.
  }, [status, storage, mayLinkOut, server, openStorage, p.scope, p.ai, p.aiCredits, p.firstRunOpen, p.lifecycleState, p.planFacts, p.manageOffered, sweeps, withdrawManage, rereadAccess, recheckSweeps, awayFeed]);

  const draftReply = useMemo(() => draftReplyOverBridgeFor(status), [status]);
  const { noticeDocument, noticeSession } = status;
  const managed = isManagedDoor(status);
  const noticeEmitter = useMemo(() => {
    return desktopEmitterFor(noticeDocument === undefined || noticeSession === undefined
      ? null : { document: noticeDocument, session: noticeSession });
  }, [noticeDocument, noticeSession]);

  const calendar = useMemo(() => {
    if (!hostedAccount || p.sessionRefused || !noticeSession) return NONE;
    const engine = p.engine;
    const mayRun = () => engine.calendarQueueReady() && p.liveNoticeScope?.() === p.scope;
    const transport = desktopCalendarWrites(noticeSession, () => {
      // The sidecar catches up its own mirror before replying. Bring that echo into this window.
      if (mayRun()) void engine.syncOnce().catch(() => undefined);
    });
    return calendarPortOf({
      engine, transport, mayRun, online: window,
      clock: { uuid: () => crypto.randomUUID(), now: Date.now },
      settings: () => readDesktopCalendarSettings(noticeSession),
      setup: {
        ...calendarSetupPortOf(desktopCalendarSetup(noticeSession), () => engine.syncOnce(), () => crypto.randomUUID()),
        ...(p.companion ? { connect: NONE, signInAgain: NONE, remove: NONE, saveSettings: NONE } : {}),
        ...(managed && !p.companion ? {
          oauthInBrowser: true,
          startOAuth: async (provider) => {
            if (p.liveNoticeScope?.() !== p.scope) return "start_failed";
            await openServerPane(provider === "google" ? "calendar-google" : "calendar-microsoft");
          },
        } : {}),
        factor: (ask) => <CalendarBrowserFactor {...ask} />,
      },
      ready: (enabledAt) => engine.calendarReady(enabledAt),
      held: () => engine.calendarHeld(),
      load: NONE,
    });
  }, [hostedAccount, managed, p.companion, p.sessionRefused, noticeSession, p.engine, p.scope, p.liveNoticeScope, openServerPane]);
  useLayoutEffect(() => {
    if (calendar === NONE) return;
    const stop = calendar.activate();
    let ready = p.engine.calendarQueueReady();
    const off = p.engine.subscribe(() => {
      if (ready || !p.engine.calendarQueueReady()) return;
      ready = true;
      calendar.resumeWrites();
    });
    return () => { off(); stop(); };
  }, [calendar, p.engine]);
  const [noticeView, setNoticeView] = useState<{
    fragment: string; owner: CalendarPort; document: number;
  } | null>(null);
  const calendarNotice = noticeView?.owner === calendar && noticeView.document === noticeDocument ? noticeView : null;
  useLayoutEffect(() => {
    if (calendarNotice === null) return;
    const { address } = frame;
    address.write(calendarNotice.fragment, "push");
    return address.subscribe(() => {
      if (address.read() !== calendarNotice.fragment)
        setNoticeView((view) => view === calendarNotice ? null : view);
    });
  }, [calendarNotice, frame.address]);

  useLayoutEffect(() => watchNoticeOpening((opening) => {
    if (p.sessionRefused || p.liveNoticeScope?.() !== p.scope || opening.scope !== p.scope ||
        opening.session !== noticeSession || opening.document !== noticeDocument) return;
    if ("event" in opening) {
      if (calendar === NONE || !p.engine.store.list<{ calendarEnabledAt?: string | null }>("settings")
        .some(({ calendarEnabledAt }) => typeof calendarEnabledAt === "string" && calendarEnabledAt !== "")) return;
      const fragment = calendarNoticeFragment(calendar, opening.event, readerZone(), opening.startMs);
      if (fragment !== null) setNoticeView({ fragment, owner: calendar, document: opening.document });
      return;
    }
    const open = opening.letter && p.engine.store.get("message", opening.letter) ? opening.letter : null;
    frame.address.write(fragmentOf({ place: "ohbox", sub: null, open, words: {}, stage: null }), "push");
  }), [p.sessionRefused, p.liveNoticeScope, p.scope, p.engine, noticeDocument, noticeSession, frame.address, calendar]);

  const connect = useMemo(() => p.firstRun ? connectWireOver(p.firstRun) : NONE, [p.firstRun]);
  const host = useMemo(() => desktopHost(p.engine, {
    status,
    session,
    sessionRefused: p.sessionRefused,
    hostLabel,
    subscriptionPage: p.manageOffered,
    storageBlock: storage !== null,
    linksOutToBilling: mayLinkOut,
    takesMailLinks: p.takesMailLinks,
    scope: p.scope,
    account: p.account,
    accountAddress: p.hostedAddress,
    accountDisplayName: p.hostedDisplayName,
    build: { version: BUILD_VERSION, commit: BUILD_SHA || null },
  }, {
    ...(offerSetup ? { setup: { setupHref: "/join", resume: resumeSetup } } : {}),
    signOut: NONE,
    reads: { mailboxes: readMailboxFacts, copyAge: readMirrorFreshness, access: NONE },
    search: status.mode === "local" ? LOCAL_SEARCH : REMOTE_SEARCH,
    wires: {
      organizerNotice: organizerNoticeOverBridge,
      gapLetters: gapLettersOverBridge,
      liveBody: p.liveBody,
      away: awayFeed?.wire ?? awayOverBridge,
      profileImport: p.companion ? NONE : profileImportOverBridge,
      images: localImageDoor,
      olderBody: olderBodyOverBridge,
      folderSummary: async (id) => {
        const response = await bridgeFetch(`/folders/${encodeURIComponent(id)}/summary`);
        return response.ok ? await response.json() : null;
      },
      junk: junkOverBridge,
      trash: trashOverBridge,
      suggest: cloudSuggestWire,
      draftReply,
      consent: { account: consentOverBridge, standalone: consentOverBridgeStandalone },
      firstRun: p.firstRun ?? NONE,
      connect,
      seedReview: DESKTOP_REVIEW,
      screening: hasScreening ? DESKTOP_SCREENING : NONE,
      autoFiled: hasScreening ? DESKTOP_AUTO_FILED : NONE,
      ownModelAutoSuggest,
      mailboxes,
      calendar,
    },
    features,
    notifications: p.companion ? NONE : { ...desktopNotificationHost, emitter: noticeEmitter, liveNoticeScope: p.liveNoticeScope },
    badge: p.companion ? NONE : p.onUnread,
    frame: calendar !== NONE && managed ? { ...frame, calendar: calendarEntry }
      : calendarNotice === null ? frame : {
      ...frame,
      calendar: { ...calendarEntry, notice: { fragment: calendarNotice.fragment, place: calendarNoticePlace } },
    },
    language,
    /* The webview's new-window request, which the shell opens in the person's own browser, on a press alone. */
    openLink: browserOpenLink,
    /* The file door saves and stages through the window's shell where it is armed; a preview build answers none
       and saves as a browser does. Read as the host is built: the window is armed before anything mounts. */
    saveFile: desktopFileShell(),
    pickFile: desktopDroppedFilesEnabled() ? {
      looksLikeDrag: looksLikeWithheldFileDrag,
      matchesDrop: isWithheldFileDrop,
      take: takeDroppedFiles,
    } : NONE,
    hostConnection: p.connection,
    linkIn: p.links,
  }), [p.engine, p.liveBody, status, session, p.sessionRefused, hostLabel, p.manageOffered, storage, mayLinkOut,
    p.takesMailLinks, p.companion, p.scope, p.liveNoticeScope, noticeEmitter, p.account, p.hostedAddress, p.hostedDisplayName, awayFeed, draftReply, p.firstRun, connect, mailboxes, hasScreening,
    features, p.onUnread, language, p.connection, p.links, calendar, calendarNotice,
    frame]);

  return (
    <DesktopServerSettings.Provider value={openServerPane}>
      <DesktopStorageContext.Provider value={{ facts: storage, linksOut: mayLinkOut, reread: rereadAccess, openServer: server === null ? undefined : openStorage }}>
      <DesktopInstallContext.Provider value={install}>
      <DesktopMailboxContext.Provider value={mailboxPane}>
      <DesktopAiCreditsContext.Provider value={p.aiCredits}>
      <DesktopPlanContext.Provider value={{ ...p.planFacts, state: p.lifecycleState ?? undefined }}>
      <SessionFactors.Provider value={hostedAccount && !p.sessionRefused && p.account && p.account === status.accountId ? p.factors : undefined}>
        <SearchIndexProgress.Provider value={status.mode === "local" ? readIndexProgress : null}>
          <MailFrame host={host} reserve={reserveDesktopWindow} close={closeSecondaryWindow} title={titleSecondaryWindow} focusComposer={focusSecondaryComposer} />
        </SearchIndexProgress.Provider>
      </SessionFactors.Provider>
      </DesktopPlanContext.Provider>
      </DesktopAiCreditsContext.Provider>
      </DesktopMailboxContext.Provider>
    </DesktopInstallContext.Provider>
      </DesktopStorageContext.Provider>
    </DesktopServerSettings.Provider>
  );
}

/**
 * The account's standing in the notice slot, where a hosted account stands behind the door. The way to the
 * subscription pane only on a copy that may link out to billing: the store build has no such pane, and states the
 * fact alone (`useStandingNotice`).
 */
function useAccountStanding(standing: AccountStanding | null, linksOut: boolean): FrameNotice | null {
  const { commands } = useFrame();
  return useStandingNotice(standing, linksOut ? () => commands.go({ place: "settings", sub: "billing" }) : null);
}

/** The sign-ins ohmail ended because an older copy used them again, as one notice: the advice, OK and Details. */
function useSweepsNotice(sweeps: readonly ReuseSweepLine[], recheck: () => Promise<unknown>) {
  useRecheckWhileShown(sweeps.length > 0, recheck);
  const { shown, ok } = useSweepsAnswer(sweeps, reuseSweepsOverBridge);
  const notice = useSweepsFrameNotice(shown, ok);
  return notice === null ? [] : [notice];
}
