/**
 * SETTINGS › CALENDAR ACCOUNTS: one compact sheet an account, opened in place, read from the mirror on every version.
 * A control stands only where the setup's port has its door: no port, no Add, no Sign in again, no switch.
 */
import { useEffect, useRef, useState } from "react";
import { CalendarSquare } from "@ohmail/ui/calendar";
import { Button, Empty } from "@ohmail/ui/base";
import {
  AccountRow,
  ActionPanel,
  SettingLine,
  SettingNote,
  SettingsSheet,
  type PanelVerb,
} from "@ohmail/ui/mail";
import {
  accountsOf,
  newEventsCalendarOf,
  writableOf,
  type CalendarAccount,
  type CalendarSetupPort,
} from "@ohmail/app-logic/calendar/setup";
import { useCalendarCheck } from "../../calendar/check.js";
import { calendarCheckDeadline, connectionName, useCalendarWake } from "../../calendar/connection-notice.js";
import { useFrame, useReport } from "../../frame/commands.js";
import { NONE } from "../../host/index.js";
import type { PaneBodyProps } from "../../settings/contract.js";
import { useText } from "../../text/index.js";
import { useCalendarMirror, useSetupPort } from "../../calsetup/index.js";
import { useCalendarSettings, type SettingsRead } from "../settings-read.js";
import { useWhen } from "../when.js";
import { AccountLines } from "./AccountLines.js";

/** The ways a new sign-in can be typed here; the others sign in by their own ceremony, which has no step yet. */
const TYPED = new Set(["icloud", "caldav"]);

/** Where the host hands in no setup port: every door shut, so the lines draw no control. */
export const NO_DOORS: CalendarSetupPort = {
  ways: async () => [],
  connect: "none",
  signInAgain: "none",
  remove: "none",
  check: "none",
  setCalendar: "none",
  saveSettings: "none",
};

export function AccountsPane({ sheet }: PaneBodyProps) {
  const t = useText("calsettings");
  const check = useCalendarCheck();
  const { commands, host, route } = useFrame();
  const report = useReport();
  const when = useWhen();
  const mirror = useCalendarMirror();
  const given = useSetupPort();
  const doors = given === NONE ? NO_DOORS : given;
  const settings = useCalendarSettings(mirror?.port ?? null, doors);
  const useCalendar = useCalendarSwitch(settings);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const account = route.words.account;
  const named = mirror?.connections.find((c) => c.id === account)?.id;
  useEffect(() => {
    if (named) setOpened((was) => (was.has(named) ? was : new Set(was).add(named)));
  }, [named]);
  if (mirror === null) {
    const unavailable = (
      <SettingsSheet>
        <SettingNote>{t("unread")}</SettingNote>
      </SettingsSheet>
    );
    return sheet ? sheet(unavailable) : unavailable;
  }
  const invitation = route.words.invitation;
  const setup = (words: Readonly<Record<string, string>>) =>
    commands.go({
      place: "week",
      stage: { id: "calSetup", words: { ...words, from: "settings", ...(invitation && { invitation }) } },
    });
  const accounts = accountsOf(mirror.connections, mirror.calendars);
  const writable = writableOf(mirror.calendars, mirror.connections);
  const newEvents =
    settings.said === null
      ? null
      : (newEventsCalendarOf(settings.said.newEventsCalendarId, writable)?.id ?? null);
  const save = settings.save;
  const saveNewEvents =
    save === "none"
      ? "none"
      : (id: string) => void save({ newEventsCalendarId: id }).then((done) => done || report(t("notSaved")));
  const enabled = settings.said?.enabledAt !== null;
  const off = !enabled && !settings.said?.unconfigured;
  const add =
    !enabled || doors.connect === "none"
      ? undefined
      : { label: t("accounts.add"), icon: "plus" as const, onPress: () => setup({ step: "way" }) };
  if (off || accounts.length === 0) {
    const empty = (
      <>
        {useCalendar}
        <EmptyAccounts
          settings={settings}
          off={off}
          canConnect={doors.connect !== NONE}
          onConnect={() => setup({ step: "way" })}
        />
      </>
    );
    return sheet ? sheet(empty) : empty;
  }

  const wayWord = (a: CalendarAccount) => {
    const host = a.way === "caldav" || a.way === "ics" ? a.connection.serverHost : null;
    return host ? `${t(`way.${a.way}`)} · ${host}` : t(`way.${a.way}`);
  };
  const offerOf = (a: CalendarAccount) =>
    a.state === "signedOut" && doors.connect !== "none" && doors.signInAgain !== "none" && TYPED.has(a.way)
      ? {
          label: t("accounts.signInAgain"),
          onPress: () => setup({ step: "signin", way: a.way, again: a.connection.id }),
        }
      : undefined;
  const toggle = (id: string) =>
    setOpened((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const content = (
    <>
      <>{useCalendar}</>
      <AccountRows
        accounts={accounts}
        named={named}
        tones={mirror.tones}
        doors={doors}
        newEvents={newEvents}
        writable={writable}
        opened={opened}
        t={t}
        when={when}
        offerOf={offerOf}
        toggle={toggle}
        wayWord={wayWord}
        saveNewEvents={saveNewEvents}
      />
    </>
  );
  const footerAdd =
    add && host.capabilities.products === "both" ? { ...add, label: t("accounts.addAccount") } : add;
  const foot =
    footerAdd || (enabled && check) ? (
      <AccountsToolbar add={footerAdd} check={enabled ? check : null} />
    ) : null;
  return sheet ? (
    sheet(content, foot)
  ) : (
    <>
      {content}
      {foot}
    </>
  );
}

function AccountRows({
  accounts,
  named,
  tones,
  doors,
  newEvents,
  writable,
  opened,
  t,
  when,
  offerOf,
  toggle,
  wayWord,
  saveNewEvents,
}: {
  accounts: readonly CalendarAccount[];
  named: string | undefined;
  tones: Parameters<typeof accountMarks>[1];
  doors: CalendarSetupPort;
  newEvents: string | null;
  writable: ReturnType<typeof writableOf>;
  opened: ReadonlySet<string>;
  t: ReturnType<typeof useText>;
  when: ReturnType<typeof useWhen>;
  offerOf: (a: CalendarAccount) => { label: string; onPress: () => void } | undefined;
  toggle: (id: string) => void;
  wayWord: (a: CalendarAccount) => string;
  saveNewEvents: "none" | ((id: string) => void);
}) {
  const now = Date.now();
  // The earliest check still in the future among the accounts in step wakes the rows; one past due drops out so the
  // next deadline still gets its wake.
  const wake = accounts.reduce(
    (earliest, a) =>
      a.state === "inStep" && calendarCheckDeadline(a.connection) > now
        ? Math.min(earliest, calendarCheckDeadline(a.connection))
        : earliest,
    Infinity,
  );
  useCalendarWake(wake);
  return (
    <>
      {accounts.map((a) => (
        <div
          key={a.connection.id}
          data-calendar-account={a.connection.id}
          ref={(row) => {
            if (row && a.connection.id === named) row.scrollIntoView({ block: "nearest" });
          }}
        >
          <AccountRow
            name={connectionName(a.connection, t)}
            address={a.connection.serverHost ?? connectionName(a.connection, t)}
            state={t(
              `accounts.state.${a.state === "inStep" && calendarCheckDeadline(a.connection) <= now ? "overdue" : a.state}`,
            )}
            facts={accountFacts(a, wayWord(a), when, t)}
            marks={accountMarks(a, tones)}
            offer={offerOf(a)}
            expanded={opened.has(a.connection.id)}
            onToggle={() => toggle(a.connection.id)}
          >
            <AccountLines
              account={a}
              tones={tones}
              port={doors}
              newEvents={newEvents}
              writable={writable}
              wayWord={wayWord(a)}
              saveNewEvents={saveNewEvents}
            />
          </AccountRow>
        </div>
      ))}
    </>
  );
}

function EmptyAccounts({
  settings,
  off,
  canConnect,
  onConnect,
}: {
  settings: SettingsRead;
  off: boolean;
  canConnect: boolean;
  onConnect: () => void;
}) {
  const t = useText("calsettings");
  const { host } = useFrame();
  const report = useReport();
  const connecting = useRef(false);
  const { said, save } = settings;
  if (off) {
    return (
      <SettingsSheet>
        <SettingNote>{t("accounts.connectionsKept")}</SettingNote>
      </SettingsSheet>
    );
  }
  const enabled = Boolean(said?.enabledAt);
  const connect = async () => {
    if (connecting.current) return;
    if (!enabled && save !== NONE) {
      const address = host.device.address.read();
      connecting.current = true;
      const done = await save({ enabled: true });
      connecting.current = false;
      if (host.device.address.read() !== address) return;
      if (!done) {
        report(t("notSaved"));
        return;
      }
    }
    onConnect();
  };
  const add =
    canConnect && said !== null && (enabled || save !== NONE)
      ? { label: t("accounts.add"), icon: "plus" as const, onPress: () => void connect() }
      : undefined;
  return <Empty label={t("accounts.none")} act={add} />;
}

function accountFacts(
  account: CalendarAccount,
  way: string,
  when: ReturnType<typeof useWhen>,
  t: ReturnType<typeof useText>,
) {
  const checked = account.state === "inStep" ? when(account.connection.lastSyncedAt) : null;
  const count = t("accounts.calendarCount", { count: account.calendars.length });
  return checked === null ? [way, count] : [way, t("accounts.checkedAt", { when: checked }), count];
}

function accountMarks(a: CalendarAccount, tones: NonNullable<ReturnType<typeof useCalendarMirror>>["tones"]) {
  if (a.calendars.length === 0) return null;
  return (
    <span className="oh-accountrow-marks" aria-hidden="true">
      {a.calendars.map((calendar) => (
        <CalendarSquare key={calendar.id} tone={tones.get(calendar.id)} hollow={!calendar.shown} />
      ))}
    </span>
  );
}

function AccountsToolbar({
  add,
  check,
}: {
  add: Pick<PanelVerb, "label" | "icon" | "onPress"> | undefined;
  check: ReturnType<typeof useCalendarCheck>;
}) {
  const t = useText("calsettings");
  const actions: PanelVerb[] = [];
  if (add) actions.push({ ...add, id: "add-account", kind: "ink", rank: 0 });
  if (check)
    actions.push({
      id: "check-accounts",
      label: t("accounts.checkNow"),
      icon: "pull",
      busy: check.busy,
      disabled: check.busy,
      onPress: check.run,
      rank: 0,
    });
  return actions.length ? <ActionPanel label={t("accounts.title")} items={actions} /> : null;
}

function useCalendarSwitch(settings: ReturnType<typeof useCalendarSettings>) {
  const { host, route, commands } = useFrame();
  const t = useText("calsettings");
  const report = useReport();
  const { save, said } = settings;
  const enabled = said?.enabledAt !== null;
  const [savingEnabled, setSavingEnabled] = useState(false);
  const canSwitch = host.features.places.settings !== NONE && save !== NONE && said !== null;
  const change = (on: boolean) => {
    if (savingEnabled || save === NONE) return;
    setSavingEnabled(true);
    const address = host.device.address.read();
    void save({ enabled: on }).then((done) => {
      setSavingEnabled(false);
      if (!done) report(t("notSaved"));
      else if (
        !on &&
        host.capabilities.products === "both" &&
        route.place === "calsettings" &&
        host.device.address.read() === address
      ) {
        commands.go({ place: "settings", sub: "calaccounts" }, { replace: true });
      }
    });
  };
  /* Off and never set up, the switch still offers ohcal: who does not want it hides it here. Saying ohcal is off
     sets it up as off, and the switch leaves; Use ohcal brings it back. */
  const hideSwitch =
    !enabled && said?.unconfigured === true && host.capabilities.products === "both"
      ? { label: t("accounts.switchLabel"), hint: t("accounts.switchHint"), hide: t("accounts.switchHide") }
      : null;
  return canSwitch
    ? calendarToggle(t("accounts.useCalendar"), enabled, savingEnabled, change, hideSwitch)
    : null;
}

function calendarToggle(
  label: string,
  enabled: boolean,
  saving: boolean,
  onChange: (on: boolean) => void,
  hideSwitch: { label: string; hint: string; hide: string } | null,
) {
  return (
    <SettingsSheet>
      <SettingLine label={label} off={saving} toggle={{ on: enabled, onChange }} />
      {hideSwitch ? (
        <SettingLine label={hideSwitch.label} description={hideSwitch.hint} off={saving}>
          <Button kind="quiet" size="s" disabled={saving} onPress={() => onChange(false)}>
            {hideSwitch.hide}
          </Button>
        </SettingLine>
      ) : null}
    </SettingsSheet>
  );
}
