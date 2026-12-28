import { useRef, useState, type RefObject } from "react";
import { clockTime, dayDate, readDateQuery, yearOf, type CalendarPort } from "@ohmail/app-logic/calendar";
import { Button, Field, Menu, MenuItem, MenuRule } from "@ohmail/ui/base";
import { Hours } from "../calsettings/view/Hours.js";
import { useCalendarSettings } from "../calsettings/settings-read.js";
import type { CalendarPlaceId } from "../frame/contract.js";
import { useLocale, useText } from "../text/index.js";
import { CalendarMiniMonth } from "./CalendarMiniMonth.js";
import { useCalendarCheck } from "./check.js";
import type { CalendarViewSettings } from "./view.js";
import type { ViewId, Where } from "./where.js";

import { useShortcutsMenu } from "../keys/ShortcutsMenuItem.js";

export type HeadMenu = "date" | "more" | "views" | "hours";
type ButtonRef = RefObject<HTMLButtonElement | null>;
type Select = (place: CalendarPlaceId) => void;

interface CalendarHeadMenuProps {
  menu: HeadMenu;
  where: Pick<Where, "anchor" | "today">;
  settings: CalendarViewSettings;
  port: CalendarPort;
  anchors: Readonly<Record<Exclude<HeadMenu, "hours">, ButtonRef>>;
  /** The views this window can show, and the one it shows: a week in a phone's room is its picked day. */
  views: readonly { value: ViewId; label: string }[];
  current: CalendarPlaceId;
  dated: boolean;
  desktop: boolean;
  /** The bar at the foot holds the views, the Year behind its own dots: they stand there alone. */
  bar: boolean;
  toDate: (day: string) => void;
  goToView: (view: ViewId, day: string) => void;
  select: Select;
  search: () => void;
  today: () => void;
  step: (direction: number) => void;
  agenda: () => void;
  invitations: () => void;
  /** What the invitations item opens on a phone; left out where it leads to a panel. */
  invitationsPopup?: "dialog";
  openSettings: () => void;
  onOpen: (menu: HeadMenu) => void;
  onClose: () => void;
}

export function CalendarHeadMenu({
  menu,
  where,
  settings,
  port,
  anchors,
  views,
  current,
  dated,
  desktop,
  bar,
  toDate,
  goToView,
  select,
  search,
  today,
  step,
  agenda,
  invitations,
  invitationsPopup,
  openSettings,
  onOpen,
  onClose,
}: CalendarHeadMenuProps) {
  const t = useText("calendar");
  const ts = useText("calsettings");
  const shortcuts = useShortcutsMenu(onClose);
  const reading = useCalendarSettings(port, "none");
  /* Closing a date that came from the More menu gives the keys back to the More button. */
  const viaMore = useRef(false);
  const run = (act: () => void) => () => {
    onClose();
    act();
  };

  if (menu === "date")
    return (
      <DateMenu
        anchor={anchors.date}
        returnTo={viaMore.current ? anchors["more"] : undefined}
        where={where}
        settings={settings}
        toDate={toDate}
        goToView={goToView}
        onClose={onClose}
      />
    );
  if (menu === "hours")
    return (
      <Menu
        key="hours"
        open
        kind="card"
        label={ts("view.hours")}
        title={ts("view.hours")}
        anchor={anchors.more}
        right
        onClose={onClose}
      >
        <Hours {...reading} step />
      </Menu>
    );

  return (
    <Menu
      key={menu}
      open
      label={t(menu)}
      anchor={anchors[menu]}
      right
      onClose={onClose}
      onKey={menu === "more" ? shortcuts.onKey : undefined}
    >
      {menu === "more" ? (
        <MoreItems
          {...{
            current,
            settings,
            port,
            dated,
            desktop,
            run,
            today,
            onOpen: (next: HeadMenu) => {
              if (next === "date") viaMore.current = true;
              onOpen(next);
            },
            search,
            step,
            invitations,
            invitationsPopup,
            agenda: bar ? undefined : agenda,
            openSettings,
          }}
        />
      ) : null}
      {((!desktop && !bar) || menu !== "more") &&
        views.map(({ value, label }) => (
          <MenuItem key={value} checked={value === current} onPress={run(() => select(value))}>
            {label}
          </MenuItem>
        ))}
      {menu === "more" ? shortcuts.item : null}
    </Menu>
  );
}

function MoreItems({
  current,
  settings,
  port,
  dated,
  desktop,
  run,
  today,
  onOpen,
  search,
  step,
  invitations,
  invitationsPopup,
  agenda,
  openSettings,
}: Pick<
  CalendarHeadMenuProps,
  | "current"
  | "settings"
  | "port"
  | "dated"
  | "desktop"
  | "today"
  | "onOpen"
  | "search"
  | "step"
  | "invitations"
  | "invitationsPopup"
  | "openSettings"
> & { run: (act: () => void) => () => void; agenda?: () => void }) {
  const t = useText("calendar");
  const ts = useText("calsettings");
  const locale = useLocale();
  const check = useCalendarCheck();
  const reading = useCalendarSettings(port, "none");
  const place = current;
  const timed = place === "day" || place === "week";
  const unit = place === "year" || place === "month" || place === "week" ? place : "day";
  return (
    <>
      {dated ? (
        <>
          <MenuItem icon="calendar" onPress={run(today)}>
            {t("today")}
          </MenuItem>
          <MenuItem icon="day" opens="dialog" onPress={() => onOpen("date")}>
            {t("goToDate")}
          </MenuItem>
        </>
      ) : null}
      <MenuItem icon="search" onPress={run(search)}>
        {t("search")}
      </MenuItem>
      {!desktop && dated && (
        <>
          <MenuItem icon="back" onPress={run(() => step(-1))}>
            {t("stepBefore", { unit })}
          </MenuItem>
          <MenuItem icon="fwd" onPress={run(() => step(1))}>
            {t("stepAfter", { unit })}
          </MenuItem>
        </>
      )}
      {!desktop && (
        <>
          <MenuItem icon="invite" opens={invitationsPopup} onPress={run(invitations)}>
            {t("invitations")}
          </MenuItem>
          {agenda && (
            <MenuItem icon="agenda" onPress={run(agenda)}>
              {t("agenda")}
            </MenuItem>
          )}
        </>
      )}
      {(timed || check) && <MenuRule />}
      {timed ? (
        <MenuItem
          icon="clock"
          opens="dialog"
          note={ts("view.hourRange", {
            from: clockTime(settings.hours.from, locale),
            to: settings.hours.to === 1440 ? "24:00" : clockTime(settings.hours.to, locale),
          })}
          disabled={reading.said === null || reading.save === "none"}
          onPress={() => onOpen("hours")}
        >
          {ts("view.hours")}
        </MenuItem>
      ) : null}
      {check ? (
        <>
          {timed && <MenuRule />}
          <MenuItem icon="pull" disabled={check.busy} onPress={run(check.run)}>
            {ts("accounts.checkNow")}
          </MenuItem>
        </>
      ) : null}
      {!desktop && (
        <MenuItem icon="settings" onPress={run(openSettings)}>
          {t("settings")}
        </MenuItem>
      )}
    </>
  );
}

function DateMenu({
  anchor,
  returnTo,
  where,
  settings,
  toDate,
  goToView,
  onClose,
}: {
  anchor: ButtonRef;
  /** Where the keys go at close when the date was opened from another control. */
  returnTo?: ButtonRef;
  where: CalendarHeadMenuProps["where"];
  settings: CalendarViewSettings;
  toDate: (day: string) => void;
  goToView: (view: ViewId, day: string) => void;
  onClose: () => void;
}) {
  const t = useText("calendar");
  const locale = useLocale();
  const [typed, setTyped] = useState("");
  /* The day typed, else the day at hand: the month under the field shows and picks the same one. */
  const day = readDateQuery(typed, where.today);
  const dateField = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const pick = (day: string) => {
    onClose();
    toDate(day);
  };
  const go = (view: ViewId, day: string) => {
    onClose();
    goToView(view, day);
  };
  return (
    <Menu
      open
      label={t("goToDate")}
      kind="card"
      anchor={anchor}
      initialFocus={dateField}
      initialFocusOnTouch={false}
      resolveReturnFocus={returnTo ? () => returnTo.current : undefined}
      onClose={onClose}
    >
      <form
        className="cal-date-jump"
        onSubmit={(event) => {
          event.preventDefault();
          if (day) pick(day);
        }}
      >
        <Field
          ref={dateField}
          label={t("date")}
          placeholder={dayDate(where.anchor, locale, yearOf(where.today))}
          value={typed}
          onChange={setTyped}
          bare
        />
        <Button kind="ink" size="s" type="submit" disabled={!day}>
          {t("go")}
        </Button>
      </form>
      <CalendarMiniMonth
        anchor={day ?? where.anchor}
        today={where.today}
        weekStart={settings.weekStart}
        weekNumbers={settings.weekNumbers}
        mode="picker"
        onPick={pick}
        onMonth={(day) => go("month", day)}
        onWeek={(day) => go("week", day)}
      />
    </Menu>
  );
}
