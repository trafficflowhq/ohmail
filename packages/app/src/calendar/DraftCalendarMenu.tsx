import { Fragment, useState } from "react";
import { hueOf, type CalendarRecord } from "@ohmail/app-logic/calendar";
import { accountsOf } from "@ohmail/app-logic/calendar/setup";
import { Menu, MenuGroup, MenuItem, MenuNote, MenuRule } from "@ohmail/ui/base";
import { CalendarSquare, type CalendarTone, type EventFormRow } from "@ohmail/ui/calendar";
import { useCalendarMirror } from "../calsetup/index.js";
import { useText, type Text } from "../text/index.js";
import type { EventDraft } from "./event-draft.js";
import type { EventMoveOptions } from "./editable-event.js";

export interface CalendarChooser {
  choices: readonly CalendarRecord[];
  selected?: CalendarRecord;
  inline?: boolean;
  choose?: (id: string, anchor: HTMLElement) => void;
  label?: string;
  note?: string;
}

export type EventCalendarMove = EventMoveOptions & {
  blocked: boolean;
  start: NonNullable<CalendarChooser["choose"]>;
};

export function useMoveChooser(move: EventCalendarMove, calendar: CalendarRecord, dirty: boolean, t: Text) {
  const [pick, setPick] = useState<{ target: string; anchor: HTMLElement } | null>(null);
  const selected = !dirty && pick ? move.destinations.find(({ id }) => id === pick.target) : undefined;
  const chooser: CalendarChooser = {
    choices: [calendar, ...move.destinations],
    selected,
    inline: true,
    choose:
      move.destinations.length && !dirty
        ? (target, anchor) => setPick(target === calendar.id ? null : { target, anchor })
        : undefined,
    label: t("actions.moveTo"),
    note:
      dirty && move.destinations.length
        ? t("actions.moveRestriction.saveFirst")
        : move.moveRestriction
          ? t(`actions.moveRestriction.${move.moveRestriction}`)
          : undefined,
  };
  return {
    chooser,
    saveMove: selected && pick ? () => move.start(selected.id, pick.anchor) : undefined,
  };
}

export function DraftCalendarMenu({
  anchor,
  choices,
  label,
  note,
  current,
  inline,
  choose,
  close,
}: {
  anchor: HTMLElement;
  choices: readonly CalendarRecord[];
  label?: string;
  note?: string;
  current: string | undefined;
  inline?: boolean;
  choose: (id: string) => void;
  close: () => void;
}) {
  const t = useText("calendar");
  return (
    <Menu
      open
      inline={inline}
      up={!inline}
      anchor={anchor}
      label={label ?? t("create.calendar")}
      onClose={close}
    >
      {note && <MenuNote>{note}</MenuNote>}
      <CalendarMenuItems {...{ choices, choose }} selection={{ current }} />
    </Menu>
  );
}

export function CalendarMenuItems({
  choices,
  choose,
  selection,
  disabled,
}: {
  choices: readonly CalendarRecord[];
  choose: (id: string) => void;
  selection?: { current: string | undefined };
  disabled?: boolean;
}) {
  const settings = useText("calsettings");
  const mirror = useCalendarMirror();
  const ids = new Set(choices.map(({ id }) => id));
  const calendars = mirror?.calendars.filter(({ id }) => ids.has(id)) ?? [];
  const accounts = accountsOf(mirror?.connections ?? [], calendars).filter(
    ({ calendars }) => calendars.length,
  );
  return accounts.map(({ connection, way, calendars }, index) => (
    <Fragment key={connection.id}>
      {index > 0 && <MenuRule />}
      <MenuGroup title={connection.label || settings(`way.${way}`)}>
        {calendars.map((choice) => (
          <MenuItem
            key={choice.id}
            leading={<CalendarSquare tone={mirror?.tones.get(choice.id) ?? hueOf(choice.color)} />}
            checked={selection && choice.id === selection.current}
            label={selection ? undefined : choice.name}
            note={settings(`way.${way}`)}
            disabled={disabled}
            onPress={() => choose(choice.id)}
          >
            {choice.name}
          </MenuItem>
        ))}
      </MenuGroup>
    </Fragment>
  ));
}

export function calendarRow(
  {
    calendar,
    tone,
    draft,
    change,
    ordinaryOnly,
    edit,
    choose,
    showAs,
    active,
  }: {
    calendar: CalendarRecord | undefined;
    tone: CalendarTone;
    draft: EventDraft;
    change: (value: Partial<EventDraft>) => void;
    ordinaryOnly?: boolean;
    edit: boolean;
    choose?: (anchor: HTMLElement) => void;
    showAs: (anchor: HTMLElement) => void;
    active?: string;
  },
  t: Text,
): EventFormRow {
  const calendarItem: EventFormRow["items"][number] = choose
    ? {
        kind: "slot",
        label: t("create.calendar"),
        value: calendar?.name ?? t("create.choose"),
        expanded: active === "calendar",
        onPress: (event) => choose(event.currentTarget),
      }
    : {
        kind: "slot",
        state: "done",
        disabled: true,
        label: t("create.calendar"),
        value: calendar?.name ?? "",
      };
  const items: EventFormRow["items"][number][] = [calendarItem];
  if (!ordinaryOnly)
    items.push(
      {
        kind: "slot",
        label: t("create.showAs"),
        value: t(draft.busy ? "create.busy" : "create.free"),
        expanded: active === "busy",
        onPress: (event) => showAs(event.currentTarget),
      },
      {
        kind: "toggle",
        label: t("create.private"),
        icon: edit && !choose ? "lock" : undefined,
        on: draft.private,
        onChange: (value) => change({ private: value }),
      },
    );
  return { id: "calendar", mark: tone, items };
}
