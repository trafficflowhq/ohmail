/** The host registers the places and surfaces the Frame draws. A change of account remounts the Frame. */
import { ShortcutHints } from "./keyboard/ShortcutHints.js";
import { useFrameStores } from "./frame-stores.js";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { calendarRefusalSentence, type CalendarPort } from "@ohmail/app-logic/calendar";
import { EngineContext } from "@ohmail/app-logic/engine";
import { FocusFollows, KeymapContext, useKeymapStore, ZoneCursor } from "@ohmail/app-logic/keys";
import { interceptLinkClicks } from "@ohmail/app-logic/session/open-external";
import { SYNC_SETTLED } from "@ohmail/app-logic/session/sync-scheduler";
import { goCompose } from "@ohmail/app-logic/writing/compose-door";
import { beginSwitch, placeSwitchKey } from "@ohmail/app-logic/session/ui-vitals";
import { NONE } from "../host/contract.js";
import type { LinkedDraft } from "../host/signals.js";
import { useText } from "../text/index.js";
import { FrameContext, type FrameInner } from "./commands.js";
import {
  type EventRef,
  type EventCloseHow,
  type FrameApi,
  type FrameCommands,
  type FrameHost,
  type GoHow,
  type LayoutPlan,
  type OverId,
  type PaneProps,
  type Route,
  type RouteTarget,
} from "./contract.js";
import { useSignal } from "./feeds.js";
import { FrameParts } from "./FrameParts.js";
import { FrameRoot } from "./FrameRoot.js";
import { ConnectionHost } from "./ConnectionHost.js";
import { ReportHost } from "./ReportHost.js";
import { useProductWindowTitle, useReaderWindowActions, useWindowHost, WindowKeys } from "./windows.js";
import { detachedLayout, layoutPlan } from "./layout-plan.js";
import { holdsItsReading, panesOf } from "./panes-of.js";
import { RoomGate } from "./room.js";
import type { RoomSeam } from "./room-store.js";
import type { ReportSlotApi } from "./report-slot.js";
import { useFrameReportSlot } from "./WindowReports.js";
import { attributesOf } from "./root-attributes.js";
import { useArrivalPress } from "./arrival-press.js";
import { MAIL_HOME, calendarOf, eventRefString, isCalendarPlace, productOf } from "./product.js";
import {
  calendarDraftHomeOf,
  calendarHome,
  routeSpot,
  useKeptReader,
  useListReturn,
  useRouteMemory,
} from "./route-memory.js";
import { fragmentOf } from "./route.js";
import { CalendarFileChooser, useCalendarFileOpen } from "./calendar-file-open.js";
import { HOME, noticePlaceAt, useFrameAddress } from "./frame-address.js";
import { Scoped } from "./scope.js";
import { useStageEntry } from "./stage-entry.js";
import "./touch-keys.css";

function updateSearchFocus(
  focus: FrameInner["searchFocus"],
  pointer: LayoutPlan["pointer"],
  from: Route,
  next: Route,
  how?: GoHow,
) {
  if (next.place === "search" && next.open === null && how?.history !== "dismiss-preview") {
    const select = how?.selectSearch === true;
    // A touch navigation press opens Search without summoning the keyboard.
    focus.set(pointer !== "coarse" || from.place === "search" || select ? { select } : null);
  } else if (next.place !== "search" && from.place === "search") {
    focus.set(null);
  }
}

function useCommands(
  host: FrameHost,
  route: Route,
  plan: LayoutPlan,
  { draft, entered, searchFocus, openingView }: ReturnType<typeof useFrameStores>,
  report: ReportSlotApi["report"],
) {
  const [railOpen, setRailOpen] = useState(false);
  useLayoutEffect(() => setRailOpen(false), [route.place, route.sub, route.open]);
  const [held, setHeld] = useState(false);
  const [over, setOver] = useState<OverId | null>(null);
  const [readerOpen, setReaderOpen] = useState(0);
  const now = useRef(route);
  now.current = route;
  const layout = useRef(plan);
  layout.current = plan;
  const readerWindow = useReaderWindowActions(host, report);
  const keptReader = useKeptReader(route, host.features.places);
  const memory = useRouteMemory(route, HOME);
  const carryList = useListReturn(host);
  const arrival = useArrivalPress();
  const go = useCallback(
    function go(to: RouteTarget, how?: GoHow) {
      const next: Route = { sub: null, open: null, stage: null, words: {}, ...to };
      /* A way back that names no letter opens the one the place kept, where a column stands for it. */
      const restore = to.open === undefined && next.stage === null && layout.current.columns === 2;
      const again = restore ? keptReader(next) : undefined;
      const fragment = fragmentOf(again === undefined ? next : { ...next, ...again });
      if (readerWindow?.go(next, now.current, fragment)) return;
      if (host.device.address.heldBefore(fragment, () => go(to, how))) return;
      if (next.place !== now.current.place || next.sub !== now.current.sub) beginSwitch(placeSwitchKey(next));
      arrival.moved(now.current, next);
      updateSearchFocus(searchFocus, layout.current.pointer, now.current, next, how);
      entered.set(how?.entered === true && next.open !== null ? { fragment, letter: next.open } : null);
      if (how?.entered && next.open !== null && fragment === host.device.address.read()) {
        host.device.address.forgetReaderPosition?.(fragment);
        setReaderOpen((count) => count + 1);
      }
      if (fragment !== host.device.address.read()) {
        const address = host.device.address;
        const handoff = carryList(now.current, next, fragment);
        const mode = how?.replace || how?.history === "dismiss-dialog" ? "replace" : "push";
        if (handoff === undefined) address.write(fragment, mode, how?.history);
        else address.write(fragment, mode, how?.history, handoff);
      }
      setRailOpen(false);
      setOver(null);
    },
    [host, keptReader, entered, readerWindow, arrival, carryList, searchFocus],
  );
  const commands: FrameCommands = useMemo(
    () => ({
      go,
      open: (letter: string | null, how?: "replace", wholeThread?: true) => {
        entered.set(null);
        const fragment = fragmentOf({ ...now.current, open: letter, wholeThread });
        if (letter !== null && how === undefined && fragment === host.device.address.read()) {
          host.device.address.forgetReaderPosition?.(fragment);
          setReaderOpen((count) => count + 1);
        }
        host.device.address.write(fragment, how ?? "push", letter === null ? "closed" : undefined);
      },
      closeAddress: () => go(memory.current.addressFrom, { replace: true }),
      closeSearch: () => go(memory.current.searchFrom),
      write: function write(letter?: LinkedDraft) {
        if (readerWindow?.write(letter)) return;
        if (host.device.address.heldBefore(fragmentOf({ ...HOME, place: "write" }), () => write(letter)))
          return;
        draft.current = letter ?? null;
        if (letter === undefined) goCompose(() => go({ place: "write" }));
        else go({ place: "write" });
      },
      rail: setRailOpen,
      hold: setHeld,
      over: setOver,
      switchProduct: (to, setupHome) => {
        if (calendarOf(host) === null) return;
        if (to === "mail" && host.capabilities.products === "calendar") return;
        const here = now.current.place;
        const { calendarView, lastCalendar, lastMail } = memory.current;
        const home = setupHome === undefined ? null : { place: setupHome };
        if (productOf(here) === to) {
          if (here === "calsettings" || here === "frommail" || here === "calsearch")
            go(home ?? calendarView ?? calendarHome(layout.current));
          return;
        }
        const opening = openingView?.current;
        const calendar = lastCalendar ?? (opening ? { place: opening } : null);
        go(to === "mail" ? lastMail : (home ?? calendar ?? calendarHome(layout.current)));
      },
      calendarDraftHome: () => calendarDraftHomeOf(memory.current),
      closeCalendarSettings: () => go(memory.current.beforeCalendarSettings ?? calendarHome(layout.current)),
      event: (ref: EventRef | null, how?: EventCloseHow) => {
        if (calendarOf(host) === null) {
          if (ref === null && noticePlaceAt(host, host.device.address.read())) go(HOME);
          return;
        }
        const here = now.current;
        if (ref === null) {
          // Only a repeated click on the calendar under the pointer is the rest of the press that opened the event.
          if (how?.repeated === true && arrival.pressing()) return;
          if (isCalendarPlace(here.place))
            host.device.address.write(fragmentOf({ ...here, open: null }), "push");
          return;
        }
        const open = eventRefString(ref);
        if (isCalendarPlace(here.place)) {
          const fragment = fragmentOf({ ...here, open });
          if (fragment !== host.device.address.read()) host.device.address.write(fragment, "push");
          return;
        }
        const there = memory.current.lastCalendar ?? calendarHome(layout.current);
        go({ place: there.place, sub: ref.day, open, words: there.words });
      },
    }),
    [go, host, draft, entered, memory, readerWindow, arrival, openingView],
  );
  return { commands, railOpen, setRailOpen, held, over, readerOpen };
}

/** Keep the report with the pressing tab when it leaves the Calendar view. */
function CalendarWriteReports({
  port,
  slot,
}: {
  port: CalendarPort;
  slot: Pick<ReportSlotApi, "reportCalendar" | "retireCalendar">;
}) {
  const text = useText("event");
  const words = useRef(text);
  words.current = text;
  const { reportCalendar, retireCalendar } = slot;
  useEffect(() => {
    const scope = Symbol();
    const retire = () => retireCalendar(scope);
    const stop = port.subscribeLateRefusals?.(
      (word, action) => reportCalendar(scope, words.current(calendarRefusalSentence(word, action))),
      retire,
    );
    return () => {
      stop?.();
      retire();
    };
  }, [port, reportCalendar, retireCalendar]);
  return null;
}

function FrameBody({ host }: { host: FrameHost }) {
  const windows = useWindowHost();
  const current = windows?.current;
  const detached = current?.kind === "reader" || current?.kind === "compose";
  const facts = useSignal(host.device.window);
  const look = useSignal(host.device.appearance);
  const address = host.device.address;
  const { route, calendar, entry } = useFrameAddress(host, facts, current);
  const placeHere = routeSpot(route);
  const [startupPlace, setStartupPlace] = useState<string | null>(() =>
    route.open === null ? placeHere : null,
  );
  const initialPlace = startupPlace === placeHere;
  if (startupPlace !== null && !initialPlace) setStartupPlace(null);
  const product = productOf(route.place);
  useProductWindowTitle(windows, product);
  const layout = product === "mail" ? look.layout : undefined;
  const plan: LayoutPlan = useMemo(() => {
    const plan = layoutPlan(facts, layout);
    return detached ? detachedLayout(plan) : plan;
  }, [detached, facts, layout]);
  const stoodProduct = useRef(product);
  const previousProduct = stoodProduct.current;
  useLayoutEffect(() => {
    stoodProduct.current = product;
  }, [product]);
  const attributes = useMemo(() => attributesOf(plan, look, facts, product), [plan, look, facts, product]);
  const slot = useFrameReportSlot();
  const calendarPort = host.wires.calendar;
  const inner = useFrameStores(address);
  const { commands, railOpen, setRailOpen, held, over, readerOpen } = useCommands(
    host,
    route,
    plan,
    inner,
    slot.report,
  );
  const calendarText = useText("calendar");
  const file = useCalendarFileOpen(host, calendarPort, commands, inner.calendarDraftSeed, slot, calendarText);
  const api: FrameApi = useMemo(
    () => ({ host, route, plan, commands, report: slot.report, over, product, previousProduct }),
    [host, route, plan, commands, slot.report, over, product, previousProduct],
  );
  const context: FrameInner = useMemo(
    () => ({ ...inner, api, initialPlace, readerOpen, railOpen: [railOpen, setRailOpen] as const }),
    [inner, api, initialPlace, readerOpen, railOpen, setRailOpen],
  );
  const stageEntry = useStageEntry(host, route, calendar, inner.owed);
  const staged = stageEntry !== NONE;
  const pane: PaneProps = { route, plan, keysHere: !staged };
  const readingShown = plan.columns === 2 || route.open !== null || holdsItsReading(entry);
  const panes = panesOf(entry, pane, readingShown, host.features.reader);
  const Above = host.features.above;
  const whose: RoomSeam = Above !== NONE || host.features.reader !== NONE ? "own" : "none";
  const root = useRef<HTMLDivElement>(null);
  const write = calendar?.writeDraft ?? commands.write;
  useLayoutEffect(() => {
    const doc = root.current?.ownerDocument;
    if (!doc || host.device.build.surface === "desktop") return;
    return interceptLinkClicks(doc, { trustSameOrigin: true, write });
  }, [host.device.build.surface, write]);
  const CalendarAbove = calendar?.Above;
  const parts = detached ? (
    <main className="fr-frame fr-secondary">
      <ConnectionHost host={host} feed={inner.connection} notices={inner.notices} commands={commands} />
      {panes.reading}
      <div className="fr-report">
        <ReportHost slot={slot} />
      </div>
    </main>
  ) : (
    <FrameParts
      host={host}
      inner={inner}
      plan={plan}
      route={route}
      commands={commands}
      slot={slot}
      panes={panes}
      pane={pane}
      stage={stageEntry}
      railOpen={railOpen}
      held={held}
      holds={holdsItsReading(entry)}
      over={over}
    />
  );

  return (
    <FrameContext.Provider value={context}>
      {file.events && <CalendarFileChooser events={file.events} cancel={file.cancel} choose={file.choose} />}
      {calendarPort !== NONE && calendarPort?.subscribeLateRefusals && (
        <CalendarWriteReports port={calendarPort} slot={slot} />
      )}
      <FrameRoot drawn={root} attributes={attributes} held={held || staged}>
        <ShortcutHints enabled={plan.device !== "phone"} />
        <WindowKeys />
        <RoomGate on={whose === "own"} whose={whose}>
          {Above === NONE ? (
            CalendarAbove ? (
              <CalendarAbove>{parts}</CalendarAbove>
            ) : (
              parts
            )
          ) : (
            <Above>{CalendarAbove ? <CalendarAbove>{parts}</CalendarAbove> : parts}</Above>
          )}
        </RoomGate>
      </FrameRoot>
    </FrameContext.Provider>
  );
}

/**
 * The engine a place reads: the shell's provider where one stands above (it carries the sync loop's state), else
 * the host's own engine, settled, as over the fake host.
 */
function HostEngine({ host, children }: { host: FrameHost; children: ReactNode }) {
  const above = useContext(EngineContext);
  const own = useMemo(
    () => ({ engine: host.engine, demo: false, serverDemo: false, sync: SYNC_SETTLED }),
    [host.engine],
  );
  return above ? children : <EngineContext.Provider value={own}>{children}</EngineContext.Provider>;
}

/** The key registry with what goes with it: the zone the keys are in, said on the document, and the focus rule. */
function OwnKeys({ children }: { children: ReactNode }) {
  return (
    <KeymapContext.Provider value={useKeymapStore()}>
      <ZoneCursor />
      <FocusFollows />
      {children}
    </KeymapContext.Provider>
  );
}

/**
 * THE KEYS OF A FRAME: one table of bindings and one listener, mounted under the scope, so that a place declares its
 * keys and needs nothing of a shell, and no binding of one account answers under the next. Where a registry stands
 * above the frame (a shell that binds keys beside the frame too), the frame joins that one and mounts none: two
 * tables would answer one press twice.
 */
function Keys({ children }: { children: ReactNode }) {
  return useContext(KeymapContext) ? children : <OwnKeys>{children}</OwnKeys>;
}

/** The frame, mounted again whenever the host's scope changes. */
export function Frame({ host }: { host: FrameHost }) {
  const current = useWindowHost()?.current;
  const t = useText("frame");
  if (current && host.session.scope !== current.owner) {
    return (
      <div className="gate" role="status">
        {t("windows.wrongAccount")}
      </div>
    );
  }
  return (
    <HostEngine host={host}>
      <Scoped scope={host.session.scope}>
        <Keys>
          <FrameBody host={host} />
        </Keys>
      </Scoped>
    </HostEngine>
  );
}
