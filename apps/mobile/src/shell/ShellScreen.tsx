import { accessLock } from "../net/access-lock";
/**
 * THE SHELL'S SCREEN: the one web view filling the window, the bridge's native end, and the facts
 * that cross it. The page builds the client engine and draws the shared views; this side holds the
 * session's transport, answers the page's requests through the HTTP door, and hands it the window's
 * edges, the keyboard, the network, back and a wake as events. Until the page says it has drawn,
 * the one waiting sentence stands over it; a phone whose web view cannot carry the shell gets one
 * sentence and no view.
 */
import * as Crypto from "expo-crypto";
import { router, useFocusEffect } from "expo-router";
import * as SQLite from "expo-sqlite";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, BackHandler, Linking, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Copy } from "../copy";
import { backupExclusion, recordBackupExclusion } from "../engine/backup-exclusion";
import { nativeBackupExclusion } from "../engine/backup-exclusion-native";
import { logBackupExclusion, logUiVitals } from "../engine/engine-log";
import { ENGINE_DB_FILE } from "../engine/local-engine";
import { nativeNotificationPermission } from "../engine/notification-permission-native";
import { STORE_COPY_FILE } from "../engine/store-copy";
import { askNoticePermission, measureShellBackup, noticePermission, onShellWake } from "./doors";
import { calendarAdmits, calendarNative, calendarPreviewRevision, publishMailWidget, watchWidgetAdmission, widgetRevision } from "../calendar/calendar-native";
import { flushWidgetLinks, hasCalendarWidgetLink, hasMailWidgetLink, watchMailWidgetLinks, watchWidgetLinks } from "../calendar/opened";
import { snapshotDoor } from "../calendar/snapshot-door";
import { launchVerdict } from "./old-copy";
import { isPadDevice } from "../i18n/device";
import { activeLocale } from "../i18n/locale";
import { networkNow, onNetworkChange } from "../net/network-door";
import { plainFetch } from "../net/plain-fetch";
import { noticeDoor, noticeKindsHere } from "../notices/notice-door";
import { noticesNative } from "../notices/notices-native";
import { useWake } from "../state/wake";
import { answerWakePane, wakePaneState } from "./wake-pane";
import { usePageGround } from "./page-ground";
import { nativePosture } from "../ui/posture/posture-native";
import { foldReading, pageInsets, pageKeyboardHeight, watchFolds } from "./glass-facts";
import { watchKeyboardHeight } from "../ui/keyboard-lift";
import { buildCommit } from "../build-info";
import { appBuildNumber, appRelease } from "../net/app-release";
import { BridgeHost } from "./bridge-host";
import { askDoorAt } from "./door-at";
import type { NoticePermission, ShellConfig } from "./bridge-kinds";
import { HttpDoor } from "./http-door";
import { saveAttachment } from "./file-save";
import { FileHold } from "./file-hold";
import { nativeFileSave, nativeFileShow, nativeSmall } from "./file-save-native";
import { showAttachment } from "./file-show";
import { onOrganizerState } from "../engine/organizer-session";
import { useLocaleControls } from "../i18n/LocaleProvider";
import { phoneDiagnosticsOf } from "./phone-diagnostics-native";
import { phoneOrganizerOf } from "./phone-organize";
import { answerPhoneMailbox, readPhoneRoster } from "./phone-mailbox";
import { answerPhoneName } from "./phone-name";
import { KEPT_FAMILIES } from "./kept-families";
import { scopeOf } from "./scope";
import { Button, Txt } from "../ui/base";
import { Sentence } from "./Sentence";
import { shellNative, shellView } from "./shell-native";
import type { ShellRefusal, ShellViewHandle } from "./shell-port";
import { handoffMinter, MANAGED_ORIGIN, type ShellSession } from "../net/pairing";
import { webViewVerdict } from "./webview-check";
import { DELETE_ACCOUNT_URL, IMPRINT_URL, PRIVACY_URL, SUBPROCESSORS_URL, SUPPORT_URL, WEB_APP_URL, downloadPageOf } from "../net/account";
import { pairingDigest } from "../switch/digest";
import { switchPlaces } from "../switch/receive";
import { switchSender } from "../switch/sender";
import { switchNative } from "../switch/switch-native";
import type { SwitchNative } from "../switch/switch-port";
import { launchOnlySwitch, siblingOf } from "../variant";
import { APP } from "../variant-native";
import { CALENDAR_WAYS } from "@ohmail/app-logic/calendar/setup";

const sha256Hex = (text: string) =>
  Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, text, { encoding: Crypto.CryptoEncoding.HEX });
const sha256Base64 = (text: string) =>
  Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, text, { encoding: Crypto.CryptoEncoding.BASE64 });

/** Whether the other app is here, as native reads it now; a build without the switch module offers none. */
const otherOf = (native: SwitchNative | null) => (native === null ? "absent" : native.otherState());

export function ShellScreen({ session, top = 0 }: { session: ShellSession; top?: number }) {
  const native = shellNative();
  /* The page's own ground: what stands until the page has drawn. */
  const canvas = usePageGround();
  const switcher = useMemo(() => switchNative(), []);
  const notices = useMemo(() => noticesNative(), []);
  const calendar = useMemo(() => calendarNative(), []);
  const calendarOnly = APP.app === "ohcal";
  /* The session this screen stands for, while it stands: a notice is drawn only for the one that still does. */
  const standing = useRef<ShellSession | null>(null);
  useEffect(() => {
    standing.current = session;
    return () => { standing.current = null; };
  }, [session]);
  /* The native wake provider's latest state and controls, read at each request. */
  const wake = useWake();
  const wakeNow = useRef(wake);
  wakeNow.current = wake;
  const locale = useLocaleControls();
  const localeNow = useRef(locale);
  localeNow.current = locale;
  const os = Platform.OS === "ios" ? "ios" : "android";
  const drawnRef = useRef(false);
  const recovering = useRef(false);
  const [reloading, setReloading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [stalled, setStalled] = useState(false);
  const [scope, setScope] = useState<string | null>(null);
  const [drawn, setDrawn] = useState(false);
  const [refused, setRefused] = useState<ShellRefusal | null>(null);
  const view = useRef<ShellViewHandle | null>(null);
  const lastPlace = useRef<string | null>(null);
  const insets = useSafeAreaInsets();
  /* The page's pixels are the system's text size, which can change while it stands. */
  const { fontScale } = useWindowDimensions();
  const topInset = useRef(top);
  topInset.current = top;
  const edges = useRef(insets);
  edges.current = insets;
  const keyboard = useRef(0);
  const oldCopy = useRef<"present" | "absent">("absent");

  /* The keeper is told its families before the view exists, so the page's first word is kept; and every place the
     shell keeps mail is marked out of the backups and read back before the view exists, the worst answer recorded. */
  useEffect(() => {
    let live = true;
    void (native?.setFamilies(calendarOnly ? [] : [...KEPT_FAMILIES]) ?? Promise.resolve(false))
      .then(() => scopeOf(session.ownerKey, sha256Hex))
      .then(async (s) => {
        if (native !== null) {
          const at = native.storagePaths(s);
          const dir = String(SQLite.defaultDatabaseDirectory).replace(/\/+$/, "");
          const engine = session.standalone ? [`${dir}/${ENGINE_DB_FILE}`, `${dir}/${STORE_COPY_FILE}`] : [];
          // The calendar's record for this pairing, where the build keeps one.
          const record = calendar?.recordPath(session.profile.id) ?? "";
          const state = await measureShellBackup(
            nativeBackupExclusion(), [at.keeper, at.webData, ...engine, ...(record === "" ? [] : [record])],
          );
          recordBackupExclusion(state);
          logBackupExclusion(state, Platform.OS);
        }
        // Whether the screens' old copy of this mailbox waits to be handed across; a handed one is removed here.
        oldCopy.current = !calendarOnly && (await session.oldCopy?.present().catch(() => false)) === true ? "present" : "absent";
        if (live) setScope(s);
      });
    return () => { live = false; };
  }, [native, session, calendar, calendarOnly]);

  /* The notice permission as the phone reads it, kept current for the page's `config`. */
  const permission = useRef<NoticePermission>("default");
  useEffect(() => {
    void noticePermission(nativeNotificationPermission(), calendar).then((p) => { permission.current = p; }).catch(() => undefined);
  }, [calendar]);

  const usable = native !== null && webViewVerdict(native.webViewCheck()) === "usable";

  const host = useMemo(() => {
    const http = new HttpDoor({
      calendarOnly,
      live: () => (scope !== null && standing.current === session && !session.lifetime.aborted ? { session, scope } : null),
      ready: () => scope !== null,
      upload: plainFetch,
    });
    const config = (): ShellConfig | null => scope === null ? null : {
      app: APP.app,
      other: otherOf(switcher),
      scope,
      accountId: session.profile.accountId,
      setting: session.standalone ? "standalone"
        : session.profile.flavor === "managed" ? "managed"
        : session.profile.flavor === "selfhost" ? "selfHosted" : "desktopHost",
      serverName: session.standalone ? "" : hostOf(session.profile.origin),
      build: {
        version: appRelease() ?? null,
        commit: buildCommit(process.env.EXPO_PUBLIC_COMMIT),
        ...(APP.app === "ohcal" ? { number: appBuildNumber(Platform.OS) } : {}),
      },
      os,
      pad: isPadDevice(),
      language: activeLocale(),
      languageChoice: localeNow.current?.chosen ?? null,
      place: lastPlace.current,
      ...(recovering.current ? { recovering: true } : {}),
      oldCopy: oldCopy.current,
      notifications: permission.current,
      notices: noticeKindsHere({ platform: Platform.OS, app: APP.app, native: notices }),
      facts: {
        posture: foldReading(nativePosture(), topInset.current),
        insets: pageInsets(native, edges.current),
        keyboard: { height: pageKeyboardHeight(native, Platform.OS, keyboard.current, edges.current.bottom) },
        online: networkNow() !== "offline",
      },
    };
    /* THE SWITCH: this app's pairing named by its digest only, a code minted only for a signed-out sibling from a
       paired door; the store verb falls back to the other app's own page. */
    const launchOnly = launchOnlySwitch(APP);
    const digest = () => session.standalone
      ? Promise.resolve(null) : pairingDigest(sha256Base64, session.profile.origin, session.profile.accountId);
    const sender = switchSender({
      app: APP.app, native: switcher, inFront: () => AppState.currentState === "active", now: Date.now, digest,
      launchOnly, mint: launchOnly ? undefined : handoffMinter(session, siblingOf(APP).app),
    });
    const page = siblingOf(APP).links.host;
    /* A MAIL NOTICE THE PAGE ASKS FOR: drawn natively, for this session's pairing only while it is the one that
       stands, never on the iPhone, never while the app is in front (`notices/notice-door.ts`). */
    const door = noticeDoor({
      platform: Platform.OS, app: APP.app, native: notices, instance: session.profile.id,
      live: () => standing.current === session,
      permission: () => permission.current,
      inFront: () => AppState.currentState === "active",
    });
    const live = () => scope !== null && standing.current === session && !session.lifetime.aborted;
    /* What a person presses while the account is still being checked waits for that check, as the page's reads do. */
    const bound = async () => (session.boundAccount() ?? await session.rebind?.() ?? null) === session.profile.accountId;
    const readRoster = (signal: AbortSignal) => scope === null
      ? Promise.resolve(null)
      : readPhoneRoster(http, scope, session.profile, signal);
    /* THE CALENDAR'S RECORD THE PAGE HANDS OVER: kept natively for this session's pairing only while it stands, and
       only when it names this page's own scope (`calendar/snapshot-door.ts`). */
    const days = snapshotDoor({
      native: calendar, instance: session.profile.id, scope: () => scope,
      live: () => live() && accessLock() === null && calendarAdmits(session.profile.id),
    });
    /* A letter's file: fetched here through the door once, held for this page (`file-hold.ts`)... */
    const hold = new FileHold({ http, small: nativeSmall });
    /* ...saved where the person picks (`file-save.ts`), and opened in the system's viewer (`file-show.ts`). */
    const saving = nativeFileSave(hold, native);
    const looking = nativeFileShow(hold, native);
    const bridge: BridgeHost = new BridgeHost({
      post: (epoch, text) => {
        if (!session.lifetime.aborted) void view.current?.post(epoch, text);
      },
      config,
      app: APP.app,
      name: calendarOnly ? undefined : (request, signal) => answerPhoneName(request, session, live, signal),
      diagnostics: APP.app === "ohmail" ? phoneDiagnosticsOf(live, readRoster) : undefined,
      organize: APP.app === "ohmail" ? phoneOrganizerOf(session, live, readRoster) : undefined,
      mailbox: calendarOnly ? undefined : (request, signal) => answerPhoneMailbox(request, session, live, signal),
      hold: calendarOnly ? undefined : hold,
      files: calendarOnly || saving === null ? undefined : (request, signal) => saveAttachment(request, signal, saving),
      look: calendarOnly || looking === null ? undefined : (request, signal) => showAttachment(request, signal, looking),
      switch: {
        read: async () => ({ other: otherOf(switcher) }),
        open: async (to) => {
          const went = await sender.open(to);
          if (to.to === "compose" && went !== "opened") Alert.alert(Copy.linkOpenRefused);
          return typeof went === "string" ? { went } : went;
        },
        store: async () => ({
          opened: (await sender.store()) || (await Linking.openURL(downloadPageOf(page)).then(() => true, () => false)),
        }),
      },
      http,
      account: async (request, signal) => {
        if (request.do !== "deletePage" && request.do !== "settingsPage") return http.account(request, signal);
        if (request.scope !== scope || session.standalone || !await bound() || !live() || signal.aborted) return { refused: "foreignScope" };
        const { flavor, origin } = session.profile;
        if (flavor !== "managed" && flavor !== "selfhost") return { refused: "notReady" };
        const base = flavor === "managed" && origin.replace(/\/+$/, "") === MANAGED_ORIGIN ? WEB_APP_URL : origin;
        if (request.do === "settingsPage" && request.pane === "setup") {
          if (calendarOnly || accessLock() !== null) return { refused: "notReady" };
          return Linking.openURL(new URL("/login?next=join&fresh=1", base).href)
            .then(() => ({}), () => ({ refused: "notReady" as const }));
        }
        const page = request.do === "deletePage"
          ? new URL("/account/delete", base)
          : new URL(request.pane === "calendar" ? `/mailbox#/cal/cal-setup?step=signin&way=${CALENDAR_WAYS[0]}` : `/mailbox#/settings/${request.pane}`, base);
        return Linking.openURL(page.href).then(() => ({}), () => ({ refused: "notReady" as const }));
      },
      act: async (a) => {
        switch (a.act) {
          // The sign-out's ceremony, with its confirmations and its outcomes, stands on the door's list of servers.
          case "openServers":
          case "signOut":
            askDoorAt("servers");
            router.push("/door");
            return {};
          case "language.set": {
            const controls = localeNow.current;
            if (!controls || standing.current !== session) return { refused: "notReady" };
            await controls.setLocale(a.choice);
            return { language: activeLocale() };
          }
          case "notifications.permission":
            return { permission: (permission.current = await noticePermission(nativeNotificationPermission(), calendar)) };
          case "notifications.request":
            return { permission: (permission.current = await askNoticePermission(nativeNotificationPermission(), calendar)) };
          case "about.page": {
            if (!live()) return { refused: "notReady" };
            const page = {
              privacy: PRIVACY_URL, imprint: IMPRINT_URL, subprocessors: SUBPROCESSORS_URL,
              support: SUPPORT_URL, deleteAccount: DELETE_ACCOUNT_URL,
            }[a.page];
            return Linking.openURL(page).then(() => ({}), () => ({ refused: "notReady" as const }));
          }
          case "backup.read":
            return { backup: backupExclusion() };
          // The status bar follows the system's scheme, as the page's look does.
          case "chrome":
            return {};
          case "notices.post":
            return door.post(a.notice, a.details, a.open);
          case "calendar.guests": {
            if (!await bound() || !live()) return { refused: "notReady" };
            const recipients = a.to.map((address) => encodeURIComponent(address)).join(",");
            return Linking.openURL(`mailto:${recipients}?subject=${encodeURIComponent(a.subject)}`)
              .then(() => ({}), () => ({ refused: "notReady" as const }));
          }
          case "calendar.snapshot":
            return hasCalendarWidgetLink() ? { calendar: "denied" } : days.keep(a.snapshot, a.publication);
          case "calendar.clear":
            return hasCalendarWidgetLink() ? { calendar: "denied" } : days.clear(a.publication);
          case "calendar.join":
            if (!calendarOnly || !live() || !calendarAdmits(session.profile.id) || accessLock() !== null) return { refused: "notReady" };
            return Linking.openURL(a.href).then(() => ({}), () => ({ refused: "notReady" as const }));
          case "calendar.resolve":
            return days.target(a.generation);
          case "mail.widget.details":
            if (calendarOnly || !live() || accessLock() !== null || !calendarAdmits(session.profile.id)) return {};
            return { mailWidgetDetails: await calendar?.mailDetailsWanted(session.profile.id).catch(() => false) === true };
          case "mail.widget":
            if (calendarOnly || !live() || hasMailWidgetLink() || accessLock() !== null || session.boundAccount() !== session.profile.accountId) {
              return { refused: "notReady" };
            }
            return { mailWidgetKept: await publishMailWidget(session.profile.id, a.snapshot) };
          case "mail.widget.open": {
            if (calendarOnly || !live() || accessLock() !== null || !calendarAdmits(session.profile.id) || session.boundAccount() !== session.profile.accountId) return {};
            const target = calendar?.mailTarget(session.profile.id, a.generation, a.action);
            return target ? { mailLetter: target } : {};
          }
          // What the page's two switches say of the wake, for this session's pairing while it is the one
          // that stands: the registration is kept or taken down by it (`state/wake.tsx`).
          case "wake.want":
            if (standing.current === session) wakeNow.current.want(session.profile.id, a.wanted);
            return {};
        }
      },
      wake: (request) => answerWakePane(request, wakeNow.current, standing.current === session ? session : null, os),
      openHeld: async (token) => {
        const opened = await view.current?.openHeld(token).catch(() => false);
        if (!opened) Alert.alert(Copy.linkOpenRefused);
        return opened ?? false;
      },
      ready: (place) => {
        lastPlace.current = place;
        recovering.current = false;
        setReloading(false);
        setStalled(false);
        setRefused(null);
        drawnRef.current = true;
        setDrawn(true);
        flushWidgetLinks();
        // A place the other app opened this one at, held by the connection layer until the page could take it.
        const arrived = switchPlaces.take(session.profile.id);
        if (arrived !== null) bridge.send({ type: "linkIn", target: arrived });
      },
      place: (fragment) => { lastPlace.current = fragment; },
      note: (what, n) => { if (what === "fileWork") native?.holdForFiles?.(n > 0); },
      vitals: logUiVitals,
      /* The live scope's old copy only, and its removal only under the verdict that stamped this install. */
      oldCopy: {
        page: async (r) => {
          const door = session.oldCopy;
          if (r.scope !== scope) return { refused: "foreignScope" };
          if (door === null || oldCopy.current !== "present") return { refused: "notReady" };
          return door.page(r.after);
        },
        done: async (r) => {
          const door = session.oldCopy;
          const verdict = launchVerdict();
          if (r.scope !== scope) return { refused: "foreignScope" };
          if (door === null || verdict === null || oldCopy.current !== "present") return { refused: "notReady" };
          await door.done(verdict);
          oldCopy.current = "absent";
          return {};
        },
      },
    });
    return bridge;
    // The host is one per session and scope: a new scope is a new page.
  }, [session, scope, notices, calendar, os, calendarOnly]);

  useEffect(() => {
    const retire = () => host.begin("");
    if (session.lifetime.aborted) retire();
    session.lifetime.addEventListener("abort", retire);
    return () => {
      session.lifetime.removeEventListener("abort", retire);
      retire();
    };
  }, [host, session]);

  useEffect(() => {
    if (APP.app === "ohmail" && wake.session === session) host.send({ type: "wakePane", wake: wakePaneState(wake, os) });
  }, [host, os, session, wake]);

  useEffect(() => watchWidgetAdmission(() => {
    flushWidgetLinks();
    if (drawnRef.current) host.send({ type: "widgetRefresh", revision: widgetRevision(), calendarPreviewRevision: calendarPreviewRevision() });
  }), [host]);

  useEffect(() => APP.app === "ohmail" ? watchMailWidgetLinks((link) => {
    if (session.lifetime.aborted || !drawnRef.current || accessLock() !== null) return false;
    // A widget's place is read from native's record, which waits for the account. The page knows a notice's letter itself.
    if (link.action !== "notice" && !calendarAdmits(session.profile.id)) return false;
    host.send({ type: "mailWidget", ...link });
  }) : undefined, [host, session]);

  useEffect(() => APP.app === "ohcal" ? watchWidgetLinks((generation) => {
    if (!drawnRef.current || !calendarAdmits(session.profile.id) || accessLock() !== null) return false;
    host.send({ type: "calendarWidget", generation });
  }) : undefined, [host, session]);

  useEffect(() => {
    if (APP.app !== "ohmail" || !session.standalone) return;
    return onOrganizerState(() => host.send({ type: "organizerChanged" }));
  }, [host, session]);

  /* The facts, as they change: each one an event to the page that is open now. */
  useEffect(() => {
    host.send({ type: "insets", insets: pageInsets(native, insets) });
  }, [host, insets.top, insets.right, insets.bottom, insets.left, fontScale]);
  useEffect(() => watchFolds(nativePosture(), (reading) => host.send({ type: "posture", reading }), top), [host, top]);
  useEffect(() => {
    if (keyboard.current > 0) {
      host.send({ type: "keyboard", reading: { height: pageKeyboardHeight(native, Platform.OS, keyboard.current, insets.bottom) } });
    }
  }, [host, insets.bottom, fontScale]);
  useEffect(() => {
    const stopKeys = watchKeyboardHeight((height) => {
      keyboard.current = height;
      host.send({ type: "keyboard", reading: { height: pageKeyboardHeight(native, Platform.OS, height, edges.current.bottom) } });
    });
    const net = onNetworkChange((s) => host.send({ type: "network", online: s !== "offline" }));
    const app = AppState.addEventListener("change", (s) => {
      if (s !== "active") return host.cancelPhysicalBack();
      host.send({ type: "wake", why: "foreground" });
      // The other app may have come or gone while this one was away.
      host.send({ type: "other", state: otherOf(switcher) });
    });
    /* A place the other app opens this one at while it runs: handed to the page once it has drawn, as the launch's is. */
    const arrivals = switchPlaces.onHeld(() => {
      if (!drawnRef.current) return;
      const arrived = switchPlaces.take(session.profile.id);
      if (arrived !== null) host.send({ type: "linkIn", target: arrived });
    });
    /* A push for this pairing, from the root's wake provider: the page drains now. */
    const pushed = onShellWake((why) => host.send({ type: "wake", why }));
    return () => { stopKeys(); net(); app.remove(); pushed(); arrivals(); };
  }, [host, switcher, session]);

  useFocusEffect(useCallback(() => {
    if (Platform.OS !== "android") return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (AppState.currentState !== "active") return false;
      host.physicalBack(() => BackHandler.exitApp(), (discard, keep) => {
        Alert.alert(Copy.awayLeaveAsk, undefined, [
          { text: Copy.awayLeaveKeep, style: "cancel", onPress: keep },
          { text: Copy.awayLeaveDiscard, style: "destructive", onPress: discard },
        ], { cancelable: true, onDismiss: keep });
      });
      return true;
    });
    const blur = AppState.addEventListener("blur", () => host.windowBlur());
    return () => { host.cancelPhysicalBack(); back.remove(); blur.remove(); };
  }, [host]));

  useEffect(() => {
    if (!reloading || stalled) return;
    const timer = setTimeout(() => {
      // A slow first draw can still arrive, especially after returning from Home.
      if (!drawnRef.current) setStalled(true);
    }, 30_000);
    return () => clearTimeout(timer);
  }, [attempt, reloading, stalled]);

  if (!usable || refused?.why === "webview") {
    return <Sentence words={Copy.shellWebViewMissing} />;
  }
  const retry = stalled || refused?.why === "ended";
  const reopen = () => {
    host.begin("");
    // The automatic recovery already tried the interrupted place. Give Mail a clean way back.
    if (!calendarOnly) lastPlace.current = "#/ohbox";
    recovering.current = true;
    setAttempt((n) => n + 1);
    setReloading(true);
    setStalled(false);
    setRefused(null);
  };
  const Native = shellView();
  return (
    <View style={styles.fill}>
      <Native
        key={attempt}
        ref={view}
        style={styles.fill}
        scope={scope}
        onEpoch={({ nativeEvent: { epoch } }) => {
          host.begin(epoch);
          drawnRef.current = false;
          setDrawn(false);
          if (!epoch) {
            recovering.current = true;
            setReloading(true);
          }
        }}
        onMessage={(e) => host.receive(e.nativeEvent)}
        onLinkAsk={(event) => {
          // The confirmation can outlive the native event. Keep only its two values.
          const url = event.nativeEvent.url;
          const token = event.nativeEvent.token;
          Alert.alert(Copy.mailOpenLinkTitle, url, [
            { text: Copy.mailOpenLinkCancel, style: "cancel" },
            { text: Copy.mailOpenLinkOpen, onPress: () => host.send({ type: "linkAsk", token, url }) },
          ]);
        }}
        onMailto={(e) => { if (!calendarOnly) host.send({ type: "mailto", url: e.nativeEvent.url }); }}
        onRefused={(e) => setRefused(e.nativeEvent)}
      />
      {retry ? (
        <View style={[styles.over, { backgroundColor: canvas }]}>
          <Txt variant="body">{Copy.shellReloadFailed}</Txt>
          <Button label={Copy.shellRetry} onPress={reopen} />
        </View>
      ) : drawn ? null : (
        <View style={[styles.over, { backgroundColor: canvas }]}>
          {reloading ? <Txt variant="body">{Copy.shellReloading}</Txt> : null}
        </View>
      )}
    </View>
  );
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).hostname;
  } catch {
    return "";
  }
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  over: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center", padding: 24 },
});
