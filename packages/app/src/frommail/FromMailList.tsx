import { HeldRow } from "../calendar/HeldRow.js";
import { CalendarList } from "../calendar/patterns.js";
/**
 * FROM MAIL: the events found in letters that may be offered, one row each with Add, and Add for all of them at the
 * list's head. An event already on a shown calendar says so and leads to it, and offers no Add. With no calendar that
 * can be written, Add is not drawn. Nothing is added without a press.
 */
import { useId, useState, type MouseEventHandler } from "react";
import { Button, Empty, RefusalLine, Slot } from "@ohmail/ui/base";
import { CalendarSquare, type CalendarTone } from "@ohmail/ui/calendar";
import { ListHead, Sheet } from "@ohmail/ui/mail";
import type { CalendarPort } from "@ohmail/app-logic/calendar";
import type { FoundRow } from "@ohmail/app-logic/calendar/found";
import { useFrame } from "../frame/commands.js";
import { ProductSwitch } from "../frame/ProductSwitch.js";
import type { PaneProps } from "../frame/contract.js";
import { NONE } from "../host/index.js";
import { useLocale, useText } from "../text/index.js";
import { whenOf } from "../invitations/index.js";
import { DraftCalendarMenu } from "../calendar/DraftCalendarMenu.js";
import { useNewEvent } from "../calendar/use-new-event.js";
import { useAdd, useFound } from "./use-found.js";
import { useFoundLoading } from "./use-found-loading.js";
import "./from-mail-list.css";

export function FromMailList(props: PaneProps) {
  const { host } = useFrame();
  const t = useText("frommail");
  const port = host.wires.calendar;
  if (port === NONE) return <RefusalLine>{t("unreadable")}</RefusalLine>;
  return <ListOn port={port} {...props} />;
}

function ListOn({ port, route, plan }: PaneProps & { readonly port: CalendarPort }) {
  const { commands } = useFrame();
  const t = useText("frommail");
  const locale = useLocale();
  const found = useFound(port);
  const { add, busy } = useAdd(port, found);
  const create = useNewEvent();
  const [selected, setSelected] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [requested, setMenu] = useState<{ row: string; anchor: HTMLButtonElement } | null>(null);
  const idBase = useId();
  const phone = plan.device === "phone";
  const addable = found?.target ? found.rows.filter((r) => r.alreadyOn === null) : [];
  const menu = phone && requested && addable.some(({ id }) => id === requested.row) ? requested : null;
  if (requested && !menu) setMenu(null);
  if (found === null) return <RefusalLine>{t("noZone")}</RefusalLine>;
  const { rows, today, target, choices, toneOf, onCalendar } = found;
  const head = (
    <ListHead
      title={t("title")}
      lead={plan.rail === "dock" ? <ProductSwitch kind="round" /> : undefined}
      hot={addable.length > 0}
      aside={
        target !== null && addable.length > 1 ? (
          <Button
            kind="two"
            size="s"
            disabled={busy}
            onPress={() =>
              void add(
                addable,
                phone ? (row) => destinationOf(selected, row.id, found)?.id ?? null : target.id,
              )
            }
          >
            {t("addAll", { count: addable.length })}
          </Button>
        ) : null
      }
    />
  );
  const item = (row: FoundRow, index: number) => {
    const on = row.alreadyOn;
    const calendar = phone ? destinationOf(selected, row.id, found) : target;
    const time = whenOf(row.when, row.day, today, locale, t);
    const second = on === null ? (row.sourceWords ?? row.place ?? "") : t("onCalendar");
    const label = [row.title, time, second].filter(Boolean).join(" ");
    const describedBy = `${idBase}-${index}`;
    return (
      <>
        <HiddenLabel id={describedBy} text={`${label}${accountSuffix(on, phone, calendar, found.owners)}`} />
        <HeldRow
          key={row.id}
          mark={on === null ? { kind: "found" } : { kind: "calendar", tone: toneOf(onCalendar(row)) }}
          title={row.title}
          time={time}
          second={second}
          label={label}
          quiet={on === null}
          open={route.open === row.id}
          onOpen={() => commands.go({ place: "frommail", open: row.id })}
          tailAtEnd={plan.device === "desktop"}
          tail={
            on !== null ? (
              <ShowEvent describedBy={describedBy} onPress={() => commands.event(on)} />
            ) : calendar === null ? undefined : phone ? (
              <PhoneAddActions
                describedBy={describedBy}
                calendarName={calendar.name}
                tone={toneOf(calendar.id) ?? "neutral"}
                expanded={menu?.row === row.id}
                busy={busy}
                onPick={(event) => setMenu({ row: row.id, anchor: event.currentTarget })}
                onAdd={() => void add([row], calendar.id)}
              />
            ) : (
              <AddOne describedBy={describedBy} busy={busy} onAdd={() => void add([row], calendar.id)} />
            )
          }
        />
      </>
    );
  };
  const list =
    rows.length === 0 ? (
      <FoundEmpty create={create} />
    ) : (
      <div role="list" aria-label={t("title")}>
        {rows.map((row, index) => (
          <div role="listitem" key={row.id}>
            {item(row, index)}
          </div>
        ))}
      </div>
    );
  return phone ? (
    <div className="cal-frommail-phone">
      {head}
      <Sheet kind="plain" scroll flushBottom>
        {list}
      </Sheet>
      {menu ? (
        <DraftCalendarMenu
          anchor={menu.anchor}
          choices={choices}
          current={destinationOf(selected, menu.row, found)?.id}
          choose={(id) => {
            setSelected((previous) => new Map(previous).set(menu.row, id));
            setMenu(null);
          }}
          close={() => setMenu(null)}
        />
      ) : null}
    </div>
  ) : (
    <>
      {head}
      <div className="cal-frommail-results">{list}</div>
    </>
  );
}

const destinationOf = (
  selected: ReadonlyMap<string, string>,
  row: string,
  reading: NonNullable<ReturnType<typeof useFound>>,
) => reading.choices.find(({ id }) => id === selected.get(row)) ?? reading.target;

/** Where names repeat, the hidden label also says which account receives the pick; the tail's two controls read it. */
const accountSuffix = (
  on: FoundRow["alreadyOn"],
  phone: boolean,
  calendar: { readonly id: string } | null,
  owners: Map<string, string> | undefined,
): string => {
  const account = on === null && phone && calendar ? owners?.get(calendar.id) : undefined;
  return account === undefined ? "" : ` · ${account}`;
};

function FoundEmpty({ create }: { create: ReturnType<typeof useNewEvent> }) {
  const t = useText("frommail");
  const loading = useFoundLoading();
  return (
    <CalendarList pending={loading}>
      <div>
        <Empty
          announceLabel
          label={t(loading ? "loading" : "empty")}
          act={create ? { label: t("addManually"), onPress: () => create() } : undefined}
        />
      </div>
    </CalendarList>
  );
}

function HiddenLabel({ id, text }: { id: string; text: string }) {
  return (
    <span hidden id={id}>
      {text}
    </span>
  );
}

function AddOne({ describedBy, busy, onAdd }: { describedBy: string; busy: boolean; onAdd: () => void }) {
  const t = useText("frommail");
  return (
    <Button kind="ink" size="s" disabled={busy} describedBy={describedBy} onPress={onAdd}>
      {t("add")}
    </Button>
  );
}

function ShowEvent({ describedBy, onPress }: { describedBy: string; onPress: () => void }) {
  const t = useText("frommail");
  return (
    <Button kind="quiet" size="s" describedBy={describedBy} onPress={onPress}>
      {t("show")}
    </Button>
  );
}

function PhoneAddActions({
  describedBy,
  calendarName,
  tone,
  expanded,
  busy,
  onPick,
  onAdd,
}: {
  describedBy: string;
  calendarName: string;
  tone: CalendarTone;
  expanded: boolean;
  busy: boolean;
  onPick: MouseEventHandler<HTMLButtonElement>;
  onAdd: () => void;
}) {
  const t = useText("frommail");
  return (
    <span className="cal-frommail-actions">
      <span className="cal-frommail-target">
        <CalendarSquare tone={tone} />
        <Slot
          label={t("goesToCalendar", { name: calendarName })}
          describedBy={describedBy}
          expanded={expanded}
          disabled={busy}
          onPress={onPick}
        >
          {calendarName}
        </Slot>
      </span>
      <Button kind="two" size="s" disabled={busy} describedBy={describedBy} onPress={onAdd}>
        {t("add")}
      </Button>
    </span>
  );
}
