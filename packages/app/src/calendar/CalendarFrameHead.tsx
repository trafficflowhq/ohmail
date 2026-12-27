import { CalendarActivity } from "./CalendarActivity.js";
import { useMemo, useRef, useState } from "react";
import {
  addDays,
  dayLong,
  dayShort,
  dayNumberOf,
  firstOfMonth,
  isoOfDay,
  monthName,
  monthOfDay,
  spanOfView,
  weekOf,
  weekTitle,
  yearOf,
  type CalendarPort,
} from "@ohmail/app-logic/calendar";
import { CalendarHead, ViewSwitch } from "@ohmail/ui/calendar";
import { Doorbell } from "@ohmail/ui/mail";
import { ProductSwitch } from "../frame/ProductSwitch.js";
import type { CalendarPlaceId, FrameCommands, LayoutPlan, Route } from "../frame/contract.js";
import type { MonthRun } from "../month/use-month-run.js";
import { useInvitations } from "../invitations/index.js";
import { useLocale, useText } from "../text/index.js";
import { weekLayout, weekSpan } from "../week/index.js";
import { CalendarHeadMenu, type HeadMenu } from "./CalendarHeadMenu.js";
import { CALENDAR_KEYS, invitationsRoute, useCalendarNavigationKeys } from "./CalendarKeys.js";
import { CalendarMiniMonth } from "./CalendarMiniMonth.js";
import { titleSamples } from "./head-title-samples.js";
import { shifted, type Where, VIEWS, isView } from "./where.js";
import { useCalendarSwipe } from "./use-calendar-swipe.js";
import type { CalendarViewSettings } from "./view.js";

type Go = (to: Partial<Route> & { place: CalendarPlaceId }) => void;

interface CalendarFrameHeadProps {
  where: Where;
  route: Route;
  plan: LayoutPlan;
  agendaPanel: { visible: boolean; toggle: () => void };
  go: Go;
  commands: FrameCommands;
  keysHere: boolean;
  settings: CalendarViewSettings;
  port: CalendarPort;
  monthRun: MonthRun | null;
  onToday: (top: number | undefined) => void;
}

export function CalendarFrameHead(props: CalendarFrameHeadProps) {
  const { settings, port, go, commands } = props;
  const head = useCalendarHead(props);
  const {
    showStrip,
    swipe,
    place,
    anchor,
    today,
    toDate,
    menu,
    anchors,
    views,
    dated,
    jump,
    select,
    search,
    todayNow,
    step,
    agenda,
    invitations,
    setMenu,
    close,
    one,
    phone,
  } = head;
  return (
    <>
      {calendarHeadBar(head, props)}
      {showStrip ? (
        <div className="cal-body-strip" {...swipe}>
          <CalendarMiniMonth
            anchor={anchor}
            today={today}
            weekStart={settings.weekStart}
            weekNumbers={settings.weekNumbers}
            mode="strip"
            onPick={toDate}
            onWeek={(day) => go({ place: "week", sub: day })}
          />
        </div>
      ) : null}
      {menu ? (
        <CalendarHeadMenu
          menu={menu}
          where={head.menuDate}
          settings={settings}
          port={port}
          anchors={anchors}
          views={one ? views.filter(({ value }) => value !== "week") : views}
          current={one && place === "week" ? "day" : place}
          dated={dated}
          desktop={props.plan.device === "desktop"}
          bar={props.plan.rail === "dock" && phone}
          toDate={jump}
          goToView={(view, day) => go({ place: view, sub: day })}
          select={select}
          search={search}
          today={todayNow}
          step={step}
          agenda={agenda}
          invitations={invitations}
          openSettings={() => commands.go({ place: "calsettings" })}
          onOpen={setMenu}
          onClose={close}
        />
      ) : null}
    </>
  );
}

function headingOf(
  where: Where,
  plan: LayoutPlan,
  panelOn: boolean,
  settings: CalendarViewSettings,
  monthRun: MonthRun | null,
  locale: ReturnType<typeof useLocale>,
  t: ReturnType<typeof useText>,
) {
  const { place, anchor, anchorDay, today } = where;
  const { one } = weekLayout(plan, panelOn);
  const phone = plan.device === "phone";
  const span = spanOfView(
    place === "week" && one ? "day" : isView(place) ? place : "day",
    anchor,
    settings.weekStart,
  );
  /* The head names the days the week actually shows, so weekends hidden leave them out of the dates too. */
  const shown = place === "week" && !one ? weekSpan(anchorDay, settings) : null;
  const shownFirst = shown ? isoOfDay(shown[0]!) : span.first;
  const shownLast = shown ? isoOfDay(shown[shown.length - 1]!) : span.last;
  const visibleMonth = monthRun?.month ?? monthOfDay(anchor);
  const hot = monthRun ? visibleMonth === monthOfDay(today) : span.first <= today && today <= span.last;
  const dated = isView(place) || place === "agenda";
  const thisYear = yearOf(today);
  const single = place === "day" || (place === "week" && one);
  const title = !dated
    ? t("search")
    : single
      ? phone
        ? dayShort(anchor, locale, thisYear)
        : dayLong(anchor, locale, thisYear)
      : place === "week"
        ? weekTitle(shownFirst, shownLast, locale, thisYear)
        : place === "year"
          ? yearOf(anchor)
          : monthName(visibleMonth, locale, phone ? thisYear : null);

  const shortTitle = single
    ? dayShort(anchor, locale, thisYear)
    : place === "week"
      ? weekTitle(shownFirst, shownLast, locale, thisYear, true)
      : undefined;
  const weekNumber =
    settings.weekNumbers && !phone && (place === "day" || place === "week")
      ? weekOf(dayNumberOf(anchor)!, settings.weekStart).week
      : null;
  const todayNumber =
    single && !phone && hot ? new Intl.NumberFormat(locale).format(Number(today.slice(-2))) : undefined;
  return { one, phone, hot, dated, single, title, shortTitle, todayNumber, weekNumber, visibleMonth };
}

function useCalendarHead({
  where,
  route,
  plan,
  agendaPanel,
  go,
  commands,
  keysHere,
  settings,
  port,
  monthRun,
  onToday,
}: CalendarFrameHeadProps) {
  const t = useText("calendar");
  const locale = useLocale();
  const { place, anchor, today } = where;
  const panelOn = agendaPanel.visible;
  const heading = headingOf(where, plan, panelOn, settings, monthRun, locale, t);
  const { one, phone, dated, single, visibleMonth } = heading;
  const samples = useMemo(
    () => (dated ? titleSamples(place, single, phone, locale) : undefined),
    [dated, place, single, phone, locale],
  );
  const [menu, setMenu] = useState<HeadMenu | null>(null);
  const openDate = () => setMenu("date");
  const dateAnchor = useRef<HTMLButtonElement>(null);
  const moreAnchor = useRef<HTMLButtonElement>(null);
  const viewsAnchor = useRef<HTMLButtonElement>(null);
  const toDate = (day: string | null) => go({ place: dated ? place : "day", sub: day });
  const jump = (day: string | null) => {
    monthRun?.jump(day ?? today);
    toDate(day);
  };
  const step = (n: number) => jump(shifted(place, monthRun ? firstOfMonth(visibleMonth) : anchor, n, one));
  const todayNow = () => {
    const top = monthRun?.jump(today);
    toDate(null);
    onToday(top);
  };
  /* The day a switch carries: the route's, today's, or the month shown's first, per where the month stands. */
  const carried =
    !monthRun || visibleMonth === monthOfDay(anchor)
      ? route.sub
      : visibleMonth === monthOfDay(today)
        ? null
        : firstOfMonth(visibleMonth);
  const select = (view: CalendarPlaceId) => {
    if (view === place) return;
    go({ place: view, sub: carried });
  };
  const search = () => commands.go({ place: "calsearch", sub: route.sub });
  const agenda = () => (phone || place === "agenda" ? select("agenda") : agendaPanel.toggle());
  const invitations = () => commands.go(invitationsRoute(route));
  const waiting = useInvitations(port)?.groups.waiting ?? 0;
  const views = VIEWS.map((value, index) => ({
    value,
    label: t(`view.${value}`),
    shortcut: String(index + 1),
  }));
  useCalendarNavigationKeys({
    enabled: keysHere && menu === null && route.words.panel !== "new",
    eventOpen: route.open !== null,
    place,
    anchor,
    dated,
    panelOn,
    views,
    select,
    todayNow,
    agenda,
    openDate,
    step,
    toDate,
    selectDay: (day) => go({ place: "day", sub: day }),
    weekdaysOnly: place === "week" && !one && settings.weekends === false,
  });
  const toggleMenu = (next: HeadMenu) => setMenu((current) => (current === next ? null : next));
  const close = () => setMenu(null);
  const showStrip = phone && single;
  const swipe = useCalendarSwipe((n) => toDate(addDays(anchor, 7 * n)));

  return {
    ...heading,
    samples,
    t,
    place,
    anchor,
    today,
    /** The date menu's origin: the month shown, else where the body stands. */
    menuDate: { today, anchor: monthRun ? (carried ?? today) : anchor },
    menu,
    anchors: { date: dateAnchor, more: moreAnchor, views: viewsAnchor },
    openDate,
    toDate,
    jump,
    step,
    todayNow,
    select,
    search,
    agenda,
    invitations,
    waiting,
    views,
    toggleMenu,
    close,
    showStrip,
    swipe,
    setMenu,
  };
}

function calendarHeadBar(
  head: ReturnType<typeof useCalendarHead>,
  { plan, route, agendaPanel, monthRun }: CalendarFrameHeadProps,
) {
  const {
    t,
    place,
    dated,
    phone,
    hot,
    title,
    shortTitle,
    samples,
    todayNumber,
    weekNumber,
    menu,
    anchors,
    openDate,
    step,
    todayNow,
    select,
    search,
    agenda,
    invitations,
    waiting,
    views,
    toggleMenu,
    close,
  } = head;
  return (
    <CalendarHead
      title={title}
      shortTitle={shortTitle}
      titleSamples={samples}
      todayNumber={todayNumber}
      hot={dated && hot}
      away={!hot}
      switcher={plan.rail === "dock" ? <ProductSwitch kind="round" /> : undefined}
      {...(dated
        ? {
            goTo: {
              label: t("dateHeading", { date: title }),
              ref: anchors.date,
              onPress: menu === "date" ? close : openDate,
              open: menu === "date",
            },
            before: { label: t("before"), shortcut: CALENDAR_KEYS.before, onPress: () => step(-1) },
            after: { label: t("after"), shortcut: CALENDAR_KEYS.after, onPress: () => step(1) },
            today: {
              label: t("today"),
              keyHint: CALENDAR_KEYS.today,
              shortcut: CALENDAR_KEYS.today,
              onPress: todayNow,
              floating: phone && place === "month" && !!monthRun,
              alwaysOnPhone: route.place === "day" || route.place === "week" || route.place === "month",
            },
          }
        : {})}
      week={
        weekNumber === null
          ? undefined
          : {
              word: t("view.week"),
              short: t("weekShort"),
              number: weekNumber,
              label: t("weekNumber", { number: weekNumber }),
              onPress: place === "day" ? () => select("week") : undefined,
            }
      }
      views={
        phone ? undefined : (
          <ViewSwitch
            label={t("views")}
            views={views}
            value={isView(place) ? place : null}
            compact={plan.device === "fold"}
            menuOpen={menu === "views"}
            onChange={select}
            capsuleRef={anchors.views}
            onOpen={() => toggleMenu("views")}
          />
        )
      }
      search={{ label: t("search"), shortcut: CALENDAR_KEYS.search, onPress: search }}
      agenda={
        phone || place === "agenda"
          ? undefined
          : {
              label: t("agenda"),
              on: agendaPanel.visible,
              onPress: agenda,
            }
      }
      bell={
        <>
          {phone && <CalendarActivity header />}
          {waiting ? (
            <Doorbell
              count={String(waiting)}
              ink={phone}
              word={t("toAnswer")}
              label={t("waiting", { count: waiting })}
              expanded={route.words.panel === "invitations"}
              onPress={invitations}
            />
          ) : undefined}
        </>
      }
      more={{
        label: t("more"),
        ref: anchors.more,
        open: menu === "more" || menu === "hours",
        onPress: () => toggleMenu("more"),
      }}
    />
  );
}
