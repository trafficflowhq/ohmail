import type { MailWidgetRecord } from "../../src/calendar/mail-widget-record";
import { mailWidgetRecord } from "../../src/calendar/mail-widget-projection";
import { useNoticesVersion } from "@ohmail/app-logic/notices/browser-channels";
import { CalendarDeviceContext } from "@ohmail/app/calsettings";
/**
 * THE PAGE AS DRAWN: the frame over `phoneHost`, under the page's sentences, with the account's one engine and its
 * sync loop above it, as every shell mounts it. Never today's shell and nothing of the web app: the places the phone
 * shows are the ones registered with the frame, and where none is registered yet the frame stands with nothing in it.
 * Native holds its one waiting sentence over the page until the page says it has drawn.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ConsentContext, useConsentRow } from "@ohmail/app-logic/consent";
import { EngineContext, useDerivedVersion, useEngine, useSyncStatus, type EngineBinding } from "@ohmail/app-logic/engine";
import { SYNC_BOOTSTRAPPING, type SyncStatus } from "@ohmail/app-logic/session/sync-scheduler";
import { useSessionDead } from "@ohmail/app-logic/session/session-truth";
import { localStorageDoor } from "@ohmail/app-logic/storage/durable";
import { applyTextSize, readTextSize } from "@ohmail/app-logic/text/text-size";
import { Frame } from "@ohmail/app/frame";
import { SessionFactors } from "@ohmail/app/settings";
import { useThemeLook } from "@ohmail/app/mail/start";
import { NONE, type HostContract } from "@ohmail/app/host";
import type { PageCatalogue } from "./page-catalogue";
import { Button, Empty } from "@ohmail/ui/base";
import { useText } from "@ohmail/app/text";
import { ThemeProvider } from "@ohmail/ui/theme";
import type { NoticeChoices } from "./engine-package";
import { calendarPublisher, snapshotFromMirror, type calendarRecordClearer, type calendarRecordSender } from "./calendar-record";
import type { readHostedUser } from "./hosted-settings";
import { PhoneNotices, storedWidgetChoices } from "./notices";
import { usePhoneCalendarDevice } from "./calendar-device";
import { deviceZone } from "./device-zone";
import { PhoneLanguage, type PhoneLanguageDoor } from "./phone-language";

const themeStorage = localStorageDoor("theme");
const noAppearanceEvents = () => () => {};
const zero = () => 0;

function PhoneFrame({ host, openServers }: { readonly host: HostContract; readonly openServers?: () => Promise<unknown> }) {
  const { face, scheme } = useThemeLook();
  const themedHost = useMemo(() => {
    const look = { face, scheme };
    return {
      ...host,
      device: {
        ...host.device,
        appearance: { read: () => look, subscribe: noAppearanceEvents },
      },
    };
  }, [face, host, scheme]);
  return host.capabilities.products === "calendar" ? (
    <PhoneCalendarFrame host={themedHost} openServers={openServers} />
  ) : <Frame host={themedHost} />;
}

function PhoneCalendarFrame({ host, openServers }: { readonly host: HostContract; readonly openServers?: () => Promise<unknown> }) {
  const t = useText("phoneSettings");
  const servers = useText("servers");
  const derived = useDerivedVersion();
  const consent = useConsentRow({
    engine: host.engine, derived, facts: null, scope: host.session.scope, active: false, transport: NONE,
  });
  const unavailable = useSyncExternalStore(
    (changed) => host.engine.subscribe(changed),
    () => host.engine.calendarServerUnavailable(),
  );
  if (unavailable) {
    const entry=host.features.calendar;
    if(entry!==NONE && entry.views==="mail-patterns") return <main><Empty label={t("calendarServerUnavailable")} act={openServers ? {label:servers("title"),onPress:()=>void openServers().catch(()=>undefined)}:undefined}/></main>;
    return (
      <main>
        <p role="status">{t("calendarServerUnavailable")}</p>
        {openServers && <Button kind="two" size="s" onPress={() => void openServers().catch(() => undefined)}>{servers("title")}</Button>}
      </main>
    );
  }
  return <ConsentContext.Provider value={consent}><Frame host={host} /></ConsentContext.Provider>;
}

export interface PhonePageProps {
  readonly host: HostContract;
  readonly readAccount?: (signal: AbortSignal) => ReturnType<typeof readHostedUser>;
  readonly readDrafting?: (signal: AbortSignal) => Promise<boolean | null>;
  readonly language: PhoneLanguageDoor;
  readonly catalogue: PageCatalogue;
  readonly timeZone: string;
  /** Starts the engine's sync loop, telling each status; answers its stop. */
  readonly sync: (status: (s: SyncStatus) => void) => () => void;
  /** Told once, when the first frame has been drawn. */
  readonly drawn: () => void | Promise<unknown>;
  /** This device's notice choices, read at each settle of the copy. */
  readonly noticeChoices: () => NoticeChoices;
  readonly widgets?: WidgetPublisher;
  readonly widgetRefresh?: { read(): number; readCalendarPreview(): number; subscribe(changed: () => void): () => void };
  readonly wantsMailWidgetDetails?: () => Promise<boolean>;
  readonly sendMailWidget?: (snapshot: MailWidgetRecord | null) => Promise<boolean>;
  readonly openServers?: () => Promise<unknown>;
}

export function PhonePage({ host: initialHost, readAccount, readDrafting, language, catalogue, timeZone, sync, drawn, noticeChoices, widgets, widgetRefresh, sendMailWidget, wantsMailWidgetDetails, openServers }: PhonePageProps) {
  const [drafting, setDrafting] = useState<boolean | null>(null);
  const [identity, setIdentity] = useState<{
    read: PhonePageProps["readAccount"];
    user: Awaited<ReturnType<typeof readHostedUser>>;
  } | null>(null);
  const sessionUser = identity?.read === readAccount && identity?.user.accountId === initialHost.session.account
    ? identity.user
    : null;
  const host = useMemo(() => {
    const { session, wires } = initialHost;
    const { draftReply } = wires;
    return {
      ...initialHost,
      session: sessionUser ? {
        ...session,
        accountAddress: typeof sessionUser.email === "string" ? sessionUser.email.trim() || null : null,
        accountDisplayName: typeof sessionUser.displayName === "string" ? sessionUser.displayName.trim() || null : null,
      } : session,
      wires: drafting === null || draftReply === NONE ? wires : {
        ...wires,
        draftReply: {
          ...draftReply,
          availability: drafting ? undefined : "needsSetup" as const,
          configured: () => drafting,
        },
      },
    };
  }, [initialHost, drafting, sessionUser]);
  const appearance = host.device.appearance;
  const systemScheme = useMemo(
    () => ({ get: () => appearance.read().scheme, subscribe: appearance.subscribe }),
    [appearance],
  );
  const widgetRevision = useSyncExternalStore(widgetRefresh?.subscribe ?? noAppearanceEvents, widgetRefresh?.read ?? zero);
  const previewRevision = useSyncExternalStore(widgetRefresh?.subscribe ?? noAppearanceEvents, widgetRefresh?.readCalendarPreview ?? zero);
  const calendarOnly = host.capabilities.products === "calendar";
  const calendarDevice = usePhoneCalendarDevice(calendarOnly ? host.session.scope : null);
  const wake = host.signals.wake;
  const [systemZone, setSystemZone] = useState(timeZone);
  useEffect(() => {
    if (wake === NONE) return;
    // A wake brings the page back after travel: the device's own zone is the one the clock needs.
    return wake.subscribe((why) => {
      if (why === "foreground") setSystemZone(deviceZone());
    });
  }, [wake]);
  const zone = calendarDevice.settings.zone ?? systemZone;
  const [status, setStatus] = useState<SyncStatus>(SYNC_BOOTSTRAPPING);
  const synced = !status.bootstrapping && status.failures === 0;
  const [pageReady, setPageReady] = useState(false);
  useEffect(() => sync(setStatus), [sync]);
  useEffect(() => {
    if (!readAccount || sessionUser) return;
    const request = new AbortController();
    void readAccount(request.signal).then((user) => {
      if (!request.signal.aborted) setIdentity({ read: readAccount, user });
    }, () => undefined);
    return () => request.abort();
  }, [readAccount, sessionUser, synced]);
  useEffect(() => {
    if (!readDrafting || drafting !== null) return;
    const request = new AbortController();
    void readDrafting(request.signal).then((available) => {
      if (!request.signal.aborted) setDrafting(available);
    }, () => undefined);
    return () => request.abort();
  }, [readDrafting, drafting, synced]);
  useEffect(() => applyTextSize(readTextSize(), document.documentElement), []);
  useEffect(() => {
    const port = host.wires.calendar;
    if (port === NONE) return;
    const stop = port.activate?.();
    let ready = host.engine.calendarQueueReady();
    const off = host.engine.subscribe(() => {
      if (ready || !host.engine.calendarQueueReady()) return;
      ready = true;
      void port.flush();
    });
    return () => { off(); stop?.(); };
  }, [host]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => { void Promise.resolve(drawn()).then(() => setPageReady(true)); });
    return () => cancelAnimationFrame(frame);
    // Once per page: a page is one web view instance.
  }, []);
  const binding: EngineBinding = useMemo(
    () => ({ engine: host.engine, demo: false, serverDemo: false, sync: status }),
    [host.engine, status],
  );
  return (
    <PhoneLanguage door={language} catalogue={catalogue} timeZone={zone}>
      <CalendarDeviceContext.Provider value={calendarOnly ? calendarDevice : null}>
      <EngineContext.Provider value={binding}>
        <PhoneNotices host={host} choices={noticeChoices} />
        {sendMailWidget && pageReady && <PhoneMailWidgets key={widgetRevision} send={sendMailWidget} wantsDetails={wantsMailWidgetDetails} />}
        {widgets && pageReady && host.session.scope !== null &&
          <PhoneCalendarWidgets revision={widgetRevision} previewRevision={previewRevision} scope={host.session.scope} zone={zone} widgets={widgets} />}
        <ThemeProvider
          storage={themeStorage}
          faces
          stampPaper={host.capabilities.products === "calendar"}
          deferLinuxFace
          accountFaceScope={host.session.scope}
          systemScheme={systemScheme}
        >
          <SessionFactors.Provider value={sessionUser?.twofaEnrolled}>
            <PhoneFrame host={host} openServers={openServers} />
          </SessionFactors.Provider>
        </ThemeProvider>
      </EngineContext.Provider>
      </CalendarDeviceContext.Provider>
    </PhoneLanguage>
  );
}

interface WidgetPublisher {
  send: ReturnType<typeof calendarRecordSender>;
  clear: ReturnType<typeof calendarRecordClearer>;
  take(): string | null;
  subscribe(changed: () => void): () => void;
  open(generation: string, zone: string): Promise<void>;
}

export function PhoneCalendarWidgets({ scope, zone, widgets, revision, previewRevision }: {
  scope: string; zone: string; widgets: WidgetPublisher; revision: number; previewRevision: number;
}) {
  const engine = useEngine();
  const version = useNoticesVersion(useDerivedVersion());
  const sync = useSyncStatus();
  const dead = useSessionDead();
  const refused = dead || sync.terminal || sync.refused || sync.ownerLost || !!sync.standingDown;
  const publish = useMemo(() => calendarPublisher(widgets.send, widgets.clear), [widgets, previewRevision]);
  const opening = useRef(false);
  // A tap held during publication opens in the zone on screen when it is released, not the boot zone.
  const shownZone = useRef(zone);
  useLayoutEffect(() => { shownZone.current = zone; }, [zone]);
  // Bumping this on refusal, scope change, a new widget source or unmount discards any tap still in flight.
  const tapGeneration = useRef(0);
  useLayoutEffect(() => () => { tapGeneration.current += 1; }, [refused, scope, widgets]);
  const [settledOpen, setSettledOpen] = useState(0);
  useEffect(() => {
    const update = () => {
      if (refused) {
        widgets.take();
        void publish(null);
        return;
      }
      if (sync.bootstrapping || opening.current) return;
      const arrival = widgets.take();
      if (arrival !== null) {
        const generation = tapGeneration.current;
        opening.current = true;
        void publish.afterPublication(() => {
          if (generation !== tapGeneration.current) return;
          return widgets.open(arrival, shownZone.current);
        }).catch(() => {}).finally(() => {
          opening.current = false;
          setSettledOpen((previous) => previous + 1);
        });
        return;
      }
      void publish(snapshotFromMirror(engine.store, scope, zone, storedWidgetChoices(localStorage, scope)));
    };
    const off = widgets.subscribe(update);
    update();
    const timer = setInterval(update, 60_000);
    return () => { clearInterval(timer); off(); };
  }, [engine, publish, refused, revision, scope, settledOpen, sync.bootstrapping, version, widgets, zone]);
  return null;
}

export function PhoneMailWidgets({ send, wantsDetails }: { send: (snapshot: MailWidgetRecord | null) => Promise<boolean>; wantsDetails?: () => Promise<boolean> }) {
  const engine = useEngine();
  const version = useDerivedVersion();
  const sync = useSyncStatus();
  const dead = useSessionDead();
  const last = useRef<string | undefined>(undefined);
  const refused = dead || sync.terminal || sync.refused || sync.ownerLost || !!sync.standingDown;
  useEffect(() => {
    if (sync.bootstrapping && !refused) return;
    let live = true;
    const publish = async () => {
      const details = !refused && await wantsDetails?.();
      if (!live) return;
      const snapshot = refused ? null : mailWidgetRecord(engine.read(), details === true);
      const key = JSON.stringify(snapshot);
      if (last.current === key) return;
      // A pending send must not hold back a newer count: only a confirmed one may fill the cache again.
      last.current = undefined;
      void send(snapshot).then((kept) => { if (live && kept) last.current = key; });
    };
    publish();
    const timer = setInterval(publish, 60_000);
    return () => { live = false; clearInterval(timer); };
  }, [engine, refused, send, sync.bootstrapping, version, wantsDetails]);
  return null;
}
