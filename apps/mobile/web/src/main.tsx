import { design } from "@ohmail/tokens/design";
import { discardRetiredListSwitch, markStartup, startEnabled, rememberStartVeto } from "@ohmail/app-logic/session";
import { setUiVitalsSink } from "@ohmail/app-logic/session/ui-vitals";
import { mirrorStart } from "@ohmail/app/mail/start";
import { KeptIdbStore } from "./kept-store";
import { postureWindow } from "@ohmail/app/host/browser";
import type { MailWidgetRecord } from "../../src/calendar/mail-widget-record";
/**
 * THE SHELL'S PAGE: the phone's web view runs this, from the app's own files. `boot` comes first: it
 * finds the bridge and installs the words door before any other module can write to storage. Then
 * the page reads the kept words, asks native what it is to be, builds the client engine over the
 * bridge, answers the host contract for its setting and mounts the frame over it.
 */
import { bridge, kept } from "./boot";
import load, { recovery } from "./catalogue";
import { openCatalogue } from "./page-catalogue";
import mounted, { calendarBuild } from "./mounted";
import { createRoot, type Root } from "react-dom/client";
import { createPortal } from "react-dom";
import { phoneCalendarPort } from "./calendar-port";
import { calendarSetupPortOf } from "@ohmail/app-logic/calendar/setup";
import { CompanionSwitchContext, isCalendarPlace, routeOf } from "@ohmail/app/frame";
import { NONE } from "@ohmail/app/host";
import { portalRenderer } from "@ohmail/ui/portal-renderer";
import { mailboxTotalOf, readSearchBy } from "@ohmail/app-logic/search";
import type { SyncStatus } from "@ohmail/app-logic/session/sync-scheduler";
import { NetworkContext } from "@ohmail/app-logic/session/browser-online";
import { setComposerScope } from "@ohmail/app-logic/writing/compose";
import { prepareCalendarCopies, unsentDraftsOf, type NoticePermission } from "./engine-package";
import { benchDoor, type BenchDoor } from "./bench";
import { calendarRecordClearer, calendarRecordSender, followWidget } from "./calendar-record";
import { companionSwitch } from "./companion-switch";
import { calendarWidgetSelection } from "../../src/calendar/opened";
import type { LinkInTarget } from "../../src/shell/bridge-kinds";
import { makeMailWidgetOpener } from "./mail-widget";
import { otherAppDoor } from "./other-app";
import { note, type Bridge } from "./bridge";
import { dispatchAll } from "./cells";
import { readCalendarDevice } from "./calendar-device";
import { deviceZone } from "./device-zone";
import { hasHostedAccount } from "./account-data-panes";
import { phoneSettingsFactor, readHostedUser } from "./hosted-settings";
import { accountFetch, accountSession } from "./account-fetch";
import { bridgeFetch } from "./bridge-fetch";
import { phoneFileShell } from "./file-shell";
import { createPhoneEngine, keptStoreOf } from "./engine";
import { phoneFrameSupplies, systemAppearance } from "./frame-supplies";
import { phoneHost } from "./host";
import type { KeptStorage } from "./kept-storage";
import { phoneNoticeEmitter } from "./notice-emitter";
import { noticeLetters, openNoticeLetter } from "./notice-letter";
import { storedNoticeChoices } from "./notices";
import { takeOldCopy } from "./old-copy";
import { ownStorage } from "./owner";
import { PhonePage } from "./page";
import { onlineEvents, phoneSignals } from "./signals";
import { startPhoneSync } from "./sync";
import { Standing } from "./standing";

const element = document.getElementById("root");

async function start(bridge: Bridge, kept: KeptStorage, root: Root): Promise<void> {
  const appearance = systemAppearance(window, bridge);
  // The native copy of a person's words first, for the scope native names: nothing reads storage before it is the
  // native set. The scope is native's word, never the storage's: every mailbox's page writes the same storage.
  const { words, refused } = await bridge.request("kept", {});
  const config = await bridge.request("config", {});
  discardRetiredListSwitch(window);
  markStartup("hostReady");
  if ((config.app === "ohcal") !== calendarBuild) throw new Error("Phone app and page disagree");
  // Read the local language alongside the mailbox, before mounting either.
  const opening = openCatalogue(load, config.language, config.pad);
  const calendarOnly = calendarBuild;
  if (calendarOnly) {
    await kept.adopt([], []);
    await prepareCalendarCopies(config.scope, async (scope, rows) => (await bridge.request("keepRows", {
      scope, legacy: true, deletes: [], puts: rows.map((row) => ({ type: row.type, id: row.id, json: JSON.stringify(row) })),
    })).kept);
  } else {
    await kept.adopt(words, refused, config.scope);
  }
  ownStorage(config.scope);
  // One composer per phone WebView. Its kept words must survive a restart of the WebView process.
  if (config.app === "ohmail") setComposerScope("phone");
  // The phone's old copy of this mailbox, taken once, before the engine reads its own. One that could not be taken
  // stays, unmarked: the next start takes it again, filling only what this one lacks.
  if (!calendarOnly && config.oldCopy === "present") {
    const store = keptStoreOf(bridge, config.scope);
    try {
      await store.load();
      await takeOldCopy(bridge, config.scope, store, localStorage);
    } catch {
      note(bridge, "copyNotTaken");
    } finally {
      store.close();
    }
  }
  if (!calendarOnly) setUiVitalsSink((report) => void bridge.request("vitals", { report }).catch(() => {}));
  const { engine, store } = createPhoneEngine(config, bridge);
  if (!calendarOnly) store.onBodiesHydrated = () => markStartup("bodiesHydrated");
  // The emulator bench's door, in a page built for the bench alone (the build drops this branch otherwise).
  // The other app (the frame's switch takes this port), and the last place it opened this one at: held until a seat
  // that draws the place takes it.
  const other = otherAppDoor(bridge, config);
  let arrived: LinkInTarget | null = null;
  let widget: string | null = null;
  const widgetListeners = new Set<() => void>();
  const widgetRefreshListeners = new Set<() => void>();
  let widgetRevision = 0;
  let calendarPreviewRevision = 0;
  const widgetRefresh = {
    read: () => widgetRevision,
    readCalendarPreview: () => calendarPreviewRevision,
    subscribe(changed: () => void) {
      widgetRefreshListeners.add(changed);
      return () => { widgetRefreshListeners.delete(changed); };
    },
  };
  bridge.on((e) => {
    if (e.type === "widgetRefresh") {
      widgetRevision = e.revision;
      calendarPreviewRevision = e.calendarPreviewRevision;
      dispatchAll(widgetRefreshListeners);
    }
    if (e.type === "linkIn" && e.target.to !== "compose") arrived = e.target;
    if (config.app === "ohcal" && e.type === "calendarWidget" && calendarWidgetSelection(e.generation)) {
      widget = e.generation;
      dispatchAll(widgetListeners);
    }
  });
  const wantsMailWidgetDetails = () =>
    bridge.request("act", { act: "mail.widget.details" }).then((answer) => answer.mailWidgetDetails === true, () => false);
  const sendMailWidget = calendarOnly ? undefined : (snapshot: MailWidgetRecord | null) =>
    bridge.request("act", { act: "mail.widget", snapshot }).then((answer) => answer.mailWidgetKept === true, () => false);
  const sendCalendar = calendarRecordSender(bridge);
  const clearCalendar = calendarRecordClearer(bridge);
  if (__OHMAIL_BENCH__) {
    (window as unknown as { __ohmailBench?: BenchDoor }).__ohmailBench =
      benchDoor(engine, store, localStorage, {
        door: other, arrival: () => arrived,
        calendar: async (record) => {
          const publication = crypto.randomUUID();
          const cleared = await clearCalendar(publication);
          return cleared === "kept" ? sendCalendar(record, publication) : cleared;
        },
      });
  }
  let permission: NoticePermission = config.notifications;
  const mountedPlaces = mounted(bridge, config);
  const place = config.app === "ohcal" && (config.place === null || !isCalendarPlace(routeOf(config.place).place))
    ? `#/cal/${readCalendarDevice(config.scope).opensIn}`
    : config.place;
  const frame = phoneFrameSupplies(mountedPlaces, place, (fragment) => void bridge.request("place", { fragment }).catch(() => {}), window, appearance);
  const openMailWidget = makeMailWidgetOpener(
    (generation, action) => bridge.request("act", { act: "mail.widget.open", generation, action })
      .then(({ mailLetter }) => mailLetter),
    (fragment) => frame.address.write(fragment, "push"),
  );
  bridge.on((event) => {
    if (calendarOnly || event.type !== "mailWidget") return;
    // A notice tap: no ask to native. The generation is the page's own handle for the kept letter.
    if (event.action === "notice") {
      openNoticeLetter(config.scope, event.generation, (fragment) => frame.address.write(fragment, "push"));
      return;
    }
    void openMailWidget(event.generation, event.action);
  });
  const signals = phoneSignals(bridge, config.facts, () => unsentDraftsOf(engine.read()).length, frame.address);
  const online = onlineEvents(signals.online);
  const glassFrame = { ...frame, window: postureWindow(frame.window, signals.posture) };
  const transport = config.app === "ohcal" ? engine.calendarTransport() : null;
  const setup = transport && engine.calendarSetupTransport();
  const calendar = transport ? phoneCalendarPort(engine, transport, setup ? {
      ...calendarSetupPortOf(setup, () => engine.syncOnce(), () => crypto.randomUUID()),
      factor: phoneSettingsFactor(bridge, config, "calendar", "calendar"),
    } : undefined, online) : undefined;
  const timeZone = deviceZone();
  const widgets = config.app === "ohcal" ? {
    send: sendCalendar,
    clear: clearCalendar,
    take() { const current = widget; widget = null; return current; },
    subscribe(changed: () => void) {
      widgetListeners.add(changed);
      return () => { widgetListeners.delete(changed); };
    },
    async open(generation: string, zone: string) {
      if (!calendar) return;
      // The active tap is taken; a queued calendar tap now supersedes it, even while publication is awaited.
      const current = () => widget === null;
      const action = generation.split("/")[1];
      if (action === "invitations" || action?.startsWith("d") || action?.startsWith("m")) {
        const { widgetDay, widgetPlace } = await bridge.request("act", { act: "calendar.resolve", generation });
        if (!current()) return;
        if (widgetPlace) frame.address.write(widgetPlace, "push");
        else if (widgetDay) frame.address.write(`#/cal/day/${widgetDay}`, "push");
        return;
      }
      await followWidget(
        generation,
        async (id) => (await bridge.request("act", { act: "calendar.resolve", generation: id })).widget,
        async () => {
          const started = Date.now();
          await engine.syncOnce();
          if (engine.lastDriveAt() < started) await engine.syncOnce();
        }, store, zone, (fragment) => frame.address.write(fragment, "push"),
        (href) => { void bridge.request("act", { act: "calendar.join", href }).catch(() => undefined); },
        current,
      );
    },
  } : undefined;
  const facts = { setting: config.setting, serverName: config.serverName, scope: config.scope, accountId: config.accountId, build: config.build };
  const read = bridgeFetch(bridge, config.scope);
  const requestAccount = accountFetch(bridge, config.scope);
  const readAccount = !calendarOnly && hasHostedAccount(config.setting)
    ? (signal: AbortSignal) => readHostedUser(accountSession(read, signal), config.accountId, "full")
    : undefined;
  const readFeatures = async (signal?: AbortSignal) => {
    const response = await read("/hello", { signal });
    if (!response.ok) return null;
    const hello = await response.json() as { features?: { ai?: unknown; calendar?: unknown } } | null;
    return hello?.features;
  };
  const trial = !calendarOnly && startEnabled(window, "bodiesAfterList", "phone");
  const features = trial && config.setting !== "standalone" ? (async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await read("/hello", { signal: controller.signal });
      if (response.ok) {
        const answer = await response.json() as { product?: string; features?: { startVeto?: string[]; ai?: unknown } };
        if (answer?.product === "ohmail") return answer.features ?? {};
      }
    } catch {
      // An offline start still has its local switches.
    } finally {
      clearTimeout(timeout);
    }
    return undefined;
  })() : null;
  const readDrafting = !calendarOnly && config.setting === "selfHosted"
    ? async (signal: AbortSignal): Promise<boolean | null> => {
        if (features) {
          const ai = (await features)?.ai;
          return typeof ai === "boolean" ? ai : null;
        }
        const response = await read("/hello", { signal });
        if (!response.ok) return null;
        const hello = await response.json() as { product?: string; features?: { ai?: unknown; startVeto?: string[] } } | null;
        if (hello?.product === "ohmail") rememberStartVeto(window, config.scope, hello.features?.startVeto);
        const ai = hello?.features?.ai;
        return typeof ai === "boolean" ? ai : null;
      }
    : undefined;
  const companion = companionSwitch(other, config.os, signals, async () => {
    if (config.setting === "standalone") return false;
    const available = (await readFeatures())?.calendar;
    if (typeof available !== "boolean") return null;
    if (!available) return false;
    const said = await engine.calendarTransport()?.calendarSettings();
    if (typeof said?.enabledAt === "string" || said?.unconfigured === true) return true;
    return said?.enabledAt === null ? false : null;
  });
  const host = phoneHost(engine, facts, {
    calendarOnly,
    mailboxWires: mountedPlaces.mailboxWires,
    ...(!calendarOnly ? {
      mailFetch: read,
      confirmReplyWords: async (key) => {
        const value = localStorage.getItem(key);
        return value !== null && (await bridge.request("keep", { key, value })).kept;
      },
      files: phoneFileShell(bridge, config.scope),
      accountFetch: requestAccount,
      bridgeEpoch: bridge.epoch,
      resumeSetup: () => {
        void bridge.request("phone.account", { scope: config.scope, do: "settingsPage", pane: "setup" })
          .catch(() => undefined);
      },
      search: {
        by: config.setting === "standalone" ? "people" : () => readSearchBy(read),
        mailboxTotal: async () => {
          const response = await read("/mailboxes?counts=1");
          if (!response.ok) return null;
          const answer = await response.json() as { items?: unknown };
          return Array.isArray(answer?.items) ? mailboxTotalOf(answer.items) : null;
        },
      },
    } : {}),
    signOut: async () => { discardRetiredListSwitch(window); await bridge.request("act", { act: "signOut" }); },
    frame: frame.calendar !== NONE ? {
      ...glassFrame,
      calendar: {
        ...frame.calendar,
        writeDraft: (draft) => { void other.open({ to: "compose", draft }).catch(() => undefined); },
        writeGuests: async (to, subject) => { await bridge.request("act", { act: "calendar.guests", to, subject }); },
      },
    } : glassFrame,
    calendar,
    notifications: {
      permission: () => permission,
      request: async () => {
        const answer = await bridge.request("act", { act: "notifications.request" });
        permission = answer.permission ?? permission;
        return permission;
      },
      // The wake registration is native's. The page says whether its two switches want one (`notices.tsx`).
      syncSubscription: async (wanted) => {
        await bridge.request("act", { act: "wake.want", wanted });
        return null;
      },
      // Native draws; the page hands it the gate's answers, for the kinds native says it draws on this phone.
      emitter: phoneNoticeEmitter(bridge, config.notices, noticeLetters(config.scope)),
    },
    signals,
  });
  // The foreground wait and native push wake the same serialized drain.
  const sync = (status: (s: SyncStatus) => void) =>
    startPhoneSync(engine, !calendarOnly && config.setting !== "standalone", {
      onStatus: status,
      online,
      listen: read,
      pushWakes: (woke) => signals.wake.subscribe(() => woke()),
    });
  const catalogue = await opening;
  if (!catalogue) {
    root.render(<p role="alert">{recovery[config.language]}</p>);
    await bridge.request("ready", { place: frame.address.read() });
    return;
  }
  if (trial && store instanceof KeptIdbStore)
    mirrorStart(window, store, "phone", config.scope,
      features?.then((value) => value ? { features: value } : null) ?? null);
  root.render(
    <portalRenderer.Provider value={createPortal}>
      <NetworkContext.Provider value={signals.online}>
        <CompanionSwitchContext.Provider value={companion}>
          <PhonePage
            host={host}
            readAccount={readAccount}
            readDrafting={readDrafting}
            language={{
              choice: config.languageChoice ?? null,
              async set(choice) {
                const { language } = await bridge.request("act", { act: "language.set", choice });
                if (language === undefined) throw new Error("The phone did not confirm its language");
                return language;
              },
            }}
            catalogue={catalogue}
            timeZone={timeZone}
            sync={sync}
            openServers={() => bridge.request("act", { act: "openServers" })}
            drawn={() => bridge.request("ready", { place: frame.address.read() }).catch(() => {})}
            noticeChoices={() => storedNoticeChoices(localStorage, config.app === "ohcal", config.scope)}
            widgets={widgets}
            widgetRefresh={widgetRefresh}
            sendMailWidget={sendMailWidget}
            wantsMailWidgetDetails={wantsMailWidgetDetails}
          />
        </CompanionSwitchContext.Provider>
      </NetworkContext.Provider>
    </portalRenderer.Provider>,
  );
}

if (bridge && kept && element) {
  // The calendar's own accent before its first frame: stamped later, today's mark fades in from the mail's.
  if (calendarBuild) Object.assign(document.documentElement.dataset, { face: "paper", accent: design.productAccent.cal });
  const root = createRoot(element);
  root.render(<Standing />);
  void start(bridge, kept, root);
}
