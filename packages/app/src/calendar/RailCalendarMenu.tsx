import { useState, type RefObject } from "react";
import { Menu, MenuItem, MenuRule, type Point } from "@ohmail/ui/base";
import type { CalendarRecord } from "@ohmail/app-logic/calendar";
import type { CalendarChange, CalendarSetupPort } from "@ohmail/app-logic/calendar/setup";
import { useFrame, useReport } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useText } from "../text/index.js";
import { CalendarMenu, RemoveCalendarAccountQuestion } from "../calsettings/accounts/AccountLines.js";
import { checkNeedsWord } from "./check.js";
import { CalendarColourMenu } from "./CalendarColourMenu.js";

function reportCheck(refusal: unknown, report: ReturnType<typeof useReport>, message: string) {
  if (checkNeedsWord(refusal)) report(message);
}

type Props = {
  calendar: CalendarRecord;
  anchor: RefObject<HTMLButtonElement | null>;
  at?: Point | Element;
  close: () => void;
  shownCalendars: readonly CalendarRecord[];
  setCalendar?: Exclude<CalendarSetupPort["setCalendar"], typeof NONE>;
  check: CalendarSetupPort["check"];
  remove?: Exclude<CalendarSetupPort["remove"], typeof NONE>;
  subscription: boolean;
  newEventsHere: { on: boolean; set: () => void } | null;
};

export function RailCalendarMenu({
  calendar,
  anchor: menuAnchor,
  at,
  close: closeMenu,
  shownCalendars,
  setCalendar,
  check,
  remove,
  subscription,
  newEventsHere,
}: Props) {
  const { commands } = useFrame();
  const ts = useText("calsettings");
  const report = useReport();
  const [renaming, setRenaming] = useState(false);
  const [unsubscribe, setUnsubscribe] = useState(false);
  const [colours, setColours] = useState(false);
  const saveCalendar = (id: string, change: CalendarChange) =>
    void setCalendar?.(id, change).catch(() => report(ts("notSaved")));
  const run = (act: () => void) => () => {
    closeMenu();
    act();
  };
  const reportRefusal = (refusal: unknown) => reportCheck(refusal, report, ts("notChecked"));
  if (unsubscribe && remove)
    return (
      <RemoveCalendarAccountQuestion
        open
        anchor={menuAnchor}
        question={ts("accounts.unsubscribeAsk", { name: calendar.name })}
        label={ts("accounts.unsubscribe")}
        onClose={closeMenu}
        onConfirm={() => void remove(calendar.connectionId).catch(() => report(ts("notRemoved")))}
      />
    );
  if (colours && setCalendar)
    return (
      <CalendarColourMenu
        calendar={calendar}
        anchor={menuAnchor}
        at={at}
        close={closeMenu}
        onChange={(color) => saveCalendar(calendar.id, { color })}
      />
    );
  return (
    <CalendarMenu
      calendar={calendar}
      anchor={menuAnchor}
      at={at}
      close={closeMenu}
      renaming={renaming}
      rename={subscription ? () => setRenaming(true) : undefined}
      setName={(name) => saveCalendar(calendar.id, { name })}
      colour={setCalendar ? () => setColours(true) : undefined}
      newEventsHere={newEventsHere && { ...newEventsHere, label: ts("accounts.useForNewEvents") }}
    >
      {setCalendar && (
        <>
          <MenuItem
            icon={calendar.shown ? "x" : "calendar"}
            onPress={run(() => saveCalendar(calendar.id, { shown: !calendar.shown }))}
          >
            {ts(calendar.shown ? "accounts.hideCalendar" : "accounts.showCalendar")}
          </MenuItem>
          <MenuItem
            icon="pick"
            onPress={run(() => {
              const changes = shownCalendars.filter((item) => item.shown !== (item.id === calendar.id));
              void Promise.all(
                changes.map((item) => setCalendar(item.id, { shown: item.id === calendar.id })),
              ).catch(() => report(ts("notSaved")));
            })}
          >
            {ts("accounts.showOnlyCalendar")}
          </MenuItem>
        </>
      )}
      {check !== NONE && (
        <MenuItem
          icon="pull"
          onPress={run(() => void check(calendar.connectionId, calendar.id).catch(reportRefusal))}
        >
          {ts("accounts.checkNow")}
        </MenuItem>
      )}
      <MenuItem icon="settings" onPress={run(() => commands.go({ place: "calsettings" }))}>
        {ts("accounts.calendarSettings")}
      </MenuItem>
      {subscription && remove && (
        <>
          <MenuRule />
          <MenuItem icon="trash" onPress={() => setUnsubscribe(true)}>
            {ts("accounts.unsubscribe")}
          </MenuItem>
        </>
      )}
    </CalendarMenu>
  );
}
