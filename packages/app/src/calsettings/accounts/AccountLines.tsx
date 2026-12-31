/**
 * ONE ACCOUNT'S LINES, opened in place: its calendars, when it was last checked, and the acts the port has a door
 * for (Check now, Remove). A calendar's menu offers only what can be done here: its name here, where new events go.
 */
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { Button, Field, Menu, MenuItem, type Point } from "@ohmail/ui/base";
import { SettingLine, SettingNote } from "@ohmail/ui/mail";
import type { CalendarRecord } from "@ohmail/app-logic/calendar";
import {
  connectFaultKeyOf,
  type CalendarAccount,
  type CalendarSetupPort,
} from "@ohmail/app-logic/calendar/setup";
import { useReport } from "../../frame/commands.js";
import { useText } from "../../text/index.js";
import type { CalendarTones } from "../../calendar/tones.js";
import { calendarCheckDeadline, canBeChecked, connectionName } from "../../calendar/connection-notice.js";
import { CalendarLine } from "../../calsetup/index.js";
import { checkNeedsWord } from "../../calendar/check.js";
import { setupFaultKeyOf } from "../../calsetup/setup-fault.js";
import { useWhen } from "../when.js";
import { CalendarColourMenu } from "../../calendar/CalendarColourMenu.js";

export interface AccountLinesProps {
  readonly account: CalendarAccount;
  readonly tones: CalendarTones;
  readonly port: CalendarSetupPort;
  /** Where new events go now, and the calendars they may go to. */
  readonly newEvents: string | null;
  readonly writable: readonly CalendarRecord[];
  /** How it is connected, as a person reads it: "iCloud", "CalDAV · dav.example.org". */
  readonly wayWord: string;
  /** Makes a calendar the one new events go to; `none` where settings cannot be saved here. */
  readonly saveNewEvents: ((calendarId: string) => void) | "none";
}

/** A calendar's menu and its rename, one open at a time. */
type Open = { readonly id: string; readonly as: "menu" | "rename" | "colour" } | null;

function AccountCheck({
  check,
  at,
}: {
  check: () => Promise<unknown>;
  /** The account's sync time, so a refusal knows which account standing it was for. */
  at: string | null;
}) {
  const t = useText("calsettings");
  const [state, setState] = useState<"checking" | "failed">();
  const [refusedAt, setRefusedAt] = useState<string | null>(null);
  const word = state === "checking" ? "checking" : state === "failed" && refusedAt === at ? "failed" : null;
  return (
    <Button
      kind="quiet"
      size="s"
      disabled={state === "checking"}
      onPress={() => {
        setState("checking");
        void check().then(
          // The request schedules a check. The account shows the outcome from the mirror.
          () => {
            setState(undefined);
            setRefusedAt(null);
          },
          (refusal: unknown) => {
            // A refusal stands for the account as it was at the press; a later sync answers it.
            const needs = checkNeedsWord(refusal);
            setRefusedAt(needs ? at : null);
            setState(needs ? "failed" : undefined);
          },
        );
      }}
    >
      {t(word ? `accounts.checkState.${word}` : "accounts.checkNow")}
    </Button>
  );
}

function BehindNote({ since }: { since: string }) {
  const t = useText("calsettings");
  return <SettingNote warn>{t("accounts.behindSince", { when: since })}</SettingNote>;
}

function AccountFault({ account, renew }: { account: CalendarAccount; renew: boolean }) {
  const t = useText("calsettings");
  const faults = useText("calsetup");
  const when = useWhen();
  const { connection, fault } = account;
  if (!fault)
    return connection.status === "failing" ? (
      <BehindNote since={when(connection.updatedAt) ?? t("accounts.never")} />
    ) : null;
  return (
    <>
      <SettingNote warn>
        {faults(fault === "sign_in_refused" ? setupFaultKeyOf(fault, account.way) : connectFaultKeyOf(fault))}
      </SettingNote>
      {!renew && (
        <SettingLine label={t("accounts.errorSince")} value={when(connection.updatedAt) ?? undefined} />
      )}
    </>
  );
}

export function AccountLines({
  account,
  tones,
  port,
  newEvents,
  writable,
  wayWord,
  saveNewEvents,
}: AccountLinesProps) {
  const t = useText("calsettings");
  const report = useReport();
  const when = useWhen();
  const [open, setOpen] = useState<Open>(null);
  const [asking, setAsking] = useState(false);
  const anchor = useRef<HTMLButtonElement | null>(null);
  const removeAnchor = useRef<HTMLButtonElement>(null);
  const { connection } = account;
  const renew = account.state === "signedOut" && connection.provider === "caldav";
  const overdue = calendarCheckDeadline(connection) <= Date.now();
  const { setCalendar, check, remove } = port;
  const said = (done: Promise<unknown>, failed: string) => done.catch(() => report(t(failed)));
  const opened = open === null ? null : (account.calendars.find((k) => k.id === open.id) ?? null);

  return (
    <>
      <AccountFault account={account} renew={renew} />
      {overdue ? (
        <>
          <SettingNote warn>{t("accounts.overdueDetail")}</SettingNote>
          <SettingLine
            label={t("accounts.scheduledCheck")}
            value={when(connection.nextPollAt ?? null) ?? undefined}
          />
        </>
      ) : null}
      <div role="group" aria-label={t("accounts.calendars")}>
        {account.calendars.map((k) => (
          <CalendarLine
            key={k.id}
            calendar={k}
            tone={tones.get(k.id) ?? "neutral"}
            switchLabel={t("accounts.show", { name: k.name })}
            onToggle={
              setCalendar === "none"
                ? undefined
                : (shown) => void said(setCalendar(k.id, { shown }), "notSaved")
            }
            onMenu={
              setCalendar === "none"
                ? undefined
                : (event) => {
                    anchor.current = event.currentTarget;
                    setOpen({ id: k.id, as: "menu" });
                  }
            }
            menuOpen={open?.id === k.id && open.as === "menu"}
            defaultLabel={k.id === newEvents ? t("accounts.newEventsHere") : undefined}
            viewOnlyLabel={writable.includes(k) ? undefined : t("accounts.viewOnly")}
          />
        ))}
      </div>
      {!renew && (
        <SettingLine
          label={t("accounts.checked")}
          value={when(connection.lastSyncedAt) ?? t("accounts.never")}
        >
          {check === "none" || !canBeChecked(connection) ? null : (
            <AccountCheck check={() => check(connection.id)} at={connection.lastSyncedAt} />
          )}
        </SettingLine>
      )}
      <SettingLine label={t("accounts.connectedWith")} value={wayWord}>
        {remove === "none" ? null : (
          <Button
            kind="quiet"
            size="s"
            ref={removeAnchor}
            opens="menu"
            expanded={asking}
            onPress={() => setAsking(true)}
          >
            {t("accounts.remove")}
          </Button>
        )}
      </SettingLine>
      {remove === "none" ? null : (
        <RemoveCalendarAccountQuestion
          open={asking}
          anchor={removeAnchor}
          question={t("accounts.removeAsk", { name: connectionName(connection, t) })}
          label={t("accounts.remove")}
          onClose={() => setAsking(false)}
          onConfirm={() => void said(remove(connection.id), "notRemoved")}
        />
      )}
      {opened && setCalendar !== "none" ? (
        <CalendarActionMenu
          calendar={opened}
          open={open!}
          anchor={anchor}
          setOpen={setOpen}
          setCalendar={setCalendar}
          said={said}
          newEvents={newEvents}
          writable={writable}
          saveNewEvents={saveNewEvents}
        />
      ) : null}
    </>
  );
}

function CalendarActionMenu({
  calendar,
  open,
  anchor,
  setOpen,
  setCalendar,
  said,
  newEvents,
  writable,
  saveNewEvents,
}: {
  readonly calendar: CalendarRecord;
  readonly open: Exclude<Open, null>;
  readonly anchor: RefObject<HTMLButtonElement | null>;
  readonly setOpen: (open: Open) => void;
  readonly setCalendar: Exclude<CalendarSetupPort["setCalendar"], "none">;
  readonly said: (done: Promise<unknown>, failed: string) => void;
  readonly newEvents: string | null;
  readonly writable: readonly CalendarRecord[];
  readonly saveNewEvents: ((calendarId: string) => void) | "none";
}) {
  if (open.as === "colour")
    return (
      <CalendarColourMenu
        calendar={calendar}
        anchor={anchor}
        close={() => setOpen(null)}
        onChange={(color) => void said(setCalendar(calendar.id, { color }), "notSaved")}
      />
    );
  return (
    <CalendarMenu
      calendar={calendar}
      anchor={anchor}
      renaming={open.as === "rename"}
      rename={() => setOpen({ id: calendar.id, as: "rename" })}
      colour={() => setOpen({ id: calendar.id, as: "colour" })}
      close={() => setOpen(null)}
      setName={(name) => void said(setCalendar(calendar.id, { name }), "notSaved")}
      newEventsHere={
        saveNewEvents === "none" || !writable.includes(calendar)
          ? null
          : { on: calendar.id === newEvents, set: () => saveNewEvents(calendar.id) }
      }
    />
  );
}

export function RemoveCalendarAccountQuestion({
  open,
  anchor,
  question,
  label,
  onClose,
  onConfirm,
}: {
  open: boolean;
  anchor: RefObject<HTMLButtonElement | null>;
  question: string;
  label: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Menu
      open={open}
      onClose={onClose}
      anchor={anchor}
      kind="ask"
      label={question}
      title={question}
      avoidReport
    >
      <MenuItem
        onPress={() => {
          onClose();
          onConfirm();
        }}
      >
        {label}
      </MenuItem>
    </Menu>
  );
}

interface CalendarMenuProps {
  readonly calendar: CalendarRecord;
  readonly anchor: RefObject<HTMLButtonElement | null>;
  readonly at?: Point | Element;
  readonly children?: ReactNode;
  readonly renaming: boolean;
  readonly rename?: () => void;
  readonly colour?: () => void;
  readonly close: () => void;
  readonly setName: (name: string) => void;
  /** Where new events go; null where it cannot be set here. */
  readonly newEventsHere: { readonly on: boolean; readonly label?: string; readonly set: () => void } | null;
}

/** A calendar's menu: its name here, where new events go; and its rename as a card in the same place. */
export function CalendarMenu({
  calendar,
  anchor,
  at,
  children,
  renaming,
  rename,
  colour,
  close,
  setName,
  newEventsHere,
}: CalendarMenuProps) {
  const t = useText("calsettings");
  // Null until a person types: the field then follows the record, never a name held from an earlier render.
  const [typedOverride, setTypedOverride] = useState<string | null>(null);
  const name = typedOverride ?? calendar.name;
  return (
    <Menu
      open
      onClose={close}
      anchor={at ?? anchor}
      returnFocus={anchor.current ?? undefined}
      label={calendar.name}
      title={calendar.name}
      fit="whole"
      avoidReport
      kind={renaming ? "card" : at ? "context" : undefined}
    >
      {renaming ? (
        <>
          <Field label={t("accounts.nameHere")} value={name} onChange={setTypedOverride} row />
          <Button
            kind="ink"
            size="s"
            onPress={() => {
              close();
              if (typedOverride !== null) {
                const typed = typedOverride.trim();
                if (typed !== "" && typed !== calendar.name) setName(typed);
              }
            }}
          >
            {t("accounts.save")}
          </Button>
        </>
      ) : (
        <>
          {children}
          {colour ? (
            <MenuItem icon="tags" opens="menu" onPress={colour}>
              {t("accounts.colour")}
            </MenuItem>
          ) : null}
          {rename ? (
            <MenuItem icon="write" opens="dialog" onPress={rename}>
              {t("accounts.rename")}
            </MenuItem>
          ) : null}
          {newEventsHere === null ? null : (
            <MenuItem
              icon="plus"
              checkmark
              checked={newEventsHere.on}
              onPress={() => {
                close();
                newEventsHere.set();
              }}
            >
              {newEventsHere.label ?? t("accounts.newEventsHere")}
            </MenuItem>
          )}
        </>
      )}
    </Menu>
  );
}
