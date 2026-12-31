import { CalendarPatterns, useMailPatterns } from "./patterns.js";
import { useBrowserOnline } from "@ohmail/app-logic/session/browser-online";
import { calendarOf } from "../frame/product.js";
import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { readerZones, type CalendarPort } from "@ohmail/app-logic/calendar";
import { useDayClock } from "@ohmail/app-logic/session/day-clock";
import { dayValue } from "@ohmail/app-logic/text/format";
import { Empty } from "@ohmail/ui/base";
import { CalendarHead, InvitationCard } from "@ohmail/ui/calendar";
import type { PaneProps } from "../frame/contract.js";
import { ProductSwitch } from "../frame/ProductSwitch.js";
import { useSetupPort } from "../calsetup/index.js";
import { useSharedCalendarSettings } from "../calsettings/settings-read.js";
import { useCalendarInvitation, useFrame, useReport } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { openFace } from "./open-face.js";
import { calendarInterval } from "./event-words.js";
import { useLocale, useText, useTimeZone } from "../text/index.js";
import { useResultText } from "../text/use-result-text.js";

const EmptyCalendar = createContext(false);

const CalendarRead = createContext<"ready" | "loading" | "switched">("ready");

export function useCalendarLoading() {
  return useContext(CalendarRead) !== "ready";
}

export function useCalendarSwitched() {
  return useContext(CalendarRead) === "switched";
}

export function usePendingEvents() {
  const t = useText("calendar");
  return useCalendarLoading() ? t("loadingEvents") : null;
}

export function CalendarFirstStepScope({ port, children }: { port: CalendarPort; children: ReactNode }) {
  const { host } = useFrame();
  const setup = useSetupPort();
  const said = useSharedCalendarSettings()?.said;
  const heldConnection = useSyncExternalStore(
    port.subscribe,
    () =>
      host.engine.store.entries("calendar_connection").length > 0 ||
      host.engine.store.entries("calendar").length > 0,
    () => false,
  );
  const mirroredSwitch = useSyncExternalStore(
    port.subscribe,
    () =>
      host.engine.store.entries<{ calendarEnabledAt?: string | null }>("settings")[0]?.entity
        ?.calendarEnabledAt,
    () => undefined,
  );
  const enabledAt = said?.enabledAt;
  const goesTo = said?.newEventsCalendarId ?? null;
  const online = useBrowserOnline();
  const pending = () => port.ready?.(enabledAt) === false;
  const loading = useSyncExternalStore(port.subscribe, pending, pending);
  // Once the mirror knows the switch, an outstanding read invalidates its previous rows. A first load brings the
  // calendars with its first page, and a new event can go on them once the server's answer (this activation, and the
  // calendar new events go to) is here, that calendar too, and every row came with that page: one left from a load
  // that broke off did not.
  const first = useSyncExternalStore(
    port.subscribe,
    () => {
      const { store } = host.engine;
      if (!pending() || typeof enabledAt !== "string" || store.getCursor() !== "0") return false;
      const settings = store.entries<{ calendarEnabledAt?: string | null }>("settings")[0];
      return (
        settings?.entity?.calendarEnabledAt === enabledAt &&
        (goesTo === null || store.get("calendar", goesTo) !== undefined) &&
        (["calendar_connection", "calendar"] as const).every((kind) =>
          store.entries(kind).every((row) => row.seq === settings.seq),
        )
      );
    },
    () => false,
  );
  const read = !loading ? "ready" : first || mirroredSwitch === undefined ? "loading" : "switched";
  const check =
    typeof enabledAt === "string" && !heldConnection && setup !== NONE ? setup.hasConnections : undefined;
  const [empty, setEmpty] = useState<{ check: NonNullable<typeof check>; enabledAt: string } | null>(null);
  useEffect(() => {
    if (heldConnection) {
      // An earlier emptiness answer does not survive a connection arriving.
      setEmpty(null);
      return;
    }
    if (!online || !check || typeof enabledAt !== "string") return;
    setEmpty(null);
    let live = true;
    // A mirror still catching up does not prove the account has no connections.
    const finish = (connected: boolean | undefined) => {
      if (live) setEmpty(connected === false ? { check, enabledAt } : null);
    };
    void check().then(finish, () => finish(undefined));
    return () => {
      live = false;
    };
  }, [check, enabledAt, heldConnection, online]);
  const unconnected =
    !heldConnection &&
    ((!said && mirroredSwitch === null) ||
      said?.unconfigured === true ||
      (check !== undefined && empty?.check === check && empty?.enabledAt === enabledAt));
  const preview = calendarOf(host)?.views === "mail-patterns";
  const reading = loading && !unconnected && enabledAt !== null;
  return (
    <CalendarRead.Provider value={unconnected || enabledAt === null ? "ready" : read}>
      <EmptyCalendar.Provider value={unconnected}>
        {preview ? <CalendarPatterns pending={reading}>{children}</CalendarPatterns> : children}
      </EmptyCalendar.Provider>
    </CalendarRead.Provider>
  );
}

export function useCalendarFirstStep(): boolean {
  return useContext(EmptyCalendar);
}

export function CalendarLanding({ plan, children }: Pick<PaneProps, "plan"> & { children: ReactNode }) {
  const t = useText("calendar");
  return (
    <section className="cal-body" aria-label={t("landmark")}>
      {plan.rail === "dock" && (
        <CalendarHead title={t("landmark")} hot={false} switcher={<ProductSwitch kind="round" />} />
      )}
      <div className="cal-first-step">{children}</div>
    </section>
  );
}

export function CalendarFirstStep({ plan, recovery }: Pick<PaneProps, "plan"> & { recovery?: ReactNode }) {
  const { commands, host, route } = useFrame();
  const setup = useSetupPort();
  const settings = useSharedCalendarSettings();
  const report = useReport();
  const t = useText("calendar");
  const accounts = useText("calsettings");
  const reportWords = useResultText(accounts);
  const text = useText("readerInvitation");
  const locale = useLocale();
  const zone = useTimeZone();
  const today = dayValue(useDayClock(null, zone).toISOString(), zone);
  const pending = openFace(route, [], undefined, useCalendarInvitation().current);
  const words: Record<string, string> = pending ? { invitation: pending.id } : {};
  const preview = useMailPatterns();
  const off = preview && settings?.said?.enabledAt === null && !settings.said.unconfigured;
  const [connecting, setConnecting] = useState(false);

  async function connect() {
    if (connecting) return;
    const save = settings?.save ?? NONE;
    const said = settings?.said;
    if (
      host.capabilities.products !== "calendar" ||
      setup === NONE ||
      setup.connect === NONE ||
      (said?.enabledAt === null && (said.unconfigured !== true || save === NONE))
    ) {
      commands.go({ place: "calsettings", sub: "calaccounts", words });
      return;
    }
    const current = host.device.address.read();
    if (said?.enabledAt === null && save !== NONE) {
      setConnecting(true);
      const ok = await save({ enabled: true });
      setConnecting(false);
      if (host.device.address.read() !== current) return;
      if (!ok) {
        report(reportWords.current("notSaved"));
        return;
      }
    }
    commands.go({ place: route.place, stage: { id: "calSetup", words } });
  }

  return (
    <CalendarLanding plan={plan}>
      {recovery}
      {pending && (
        <InvitationCard
          kind={text("invitation")}
          title={pending.title}
          when={calendarInterval(pending, zone, readerZones(), today, locale, t)}
        />
      )}
      <Empty
        label={preview ? t(off ? "disabled" : "unconnected") : accounts("accounts.none")}
        act={{
          kind: "ink",
          label: t(off ? "settings" : "connect"),
          onPress: off ? () => commands.go({ place: "calsettings" }) : () => void connect(),
        }}
      />
    </CalendarLanding>
  );
}
