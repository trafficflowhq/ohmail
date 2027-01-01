import { useRef } from "react";
import type { CalendarStage, EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import { MenuRule, WaitRow } from "@ohmail/ui/base";
import { SyncActivity } from "../frame/SyncActivity.js";
import { SyncStatus } from "../frame/SyncStatus.js";
import { useFrame } from "../frame/commands.js";
import { needsWriteReview } from "./faces.js";
import { useWriteRecovery } from "./write-recovery.js";
import { eventRefString } from "../frame/product.js";
import { useLocale, useText, useTimeZone } from "../text/index.js";
import { useCalendarCheck } from "./check.js";
import {
  connectionName,
  offersSignIn,
  calendarCheckDeadline,
  useCalendarWake,
  useOverdueChecks,
} from "./connection-notice.js";
import { useMailPatterns, useChooseChange } from "./patterns.js";
import { useSources } from "./where.js";
import { saveStatus } from "./save-status.js";
import { useCalendarLoading } from "./CalendarFirstStep.js";
import {
  clockTime,
  dayLong,
  daySpanOf,
  recurrenceKeyOf,
  recurrenceKeyString,
  readerZones,
  eventTimeOf,
  keyTimeOf,
  viewOnlyOf,
  calendarRefusalSentence,
} from "@ohmail/app-logic/calendar";
import { faultToShow } from "@ohmail/app-logic/calendar/setup";

export function CalendarActivity({ header = false }: { header?: boolean }) {
  return useMailPatterns() ? <ConnectedActivity header={header} /> : null;
}

type Refusal = NonNullable<EventWithWrites["refusals"]>[number];
type CheckRow = {
  readonly id: string;
  readonly name: string;
  readonly checkedAt: number | null;
  readonly issue: string | undefined;
  readonly live: boolean;
};
function ConnectedActivity({ header }: { header: boolean }) {
  const { host } = useFrame();
  const port = host.wires.calendar;
  const { events, connections, calendars, visible } = useSources(port);

  const check = useCalendarCheck();
  const loading = useCalendarLoading();
  const t = useText("sync");
  const accounts = useText("calsettings");
  const e = useText("event");
  const zone = useTimeZone();
  const now = Date.now();
  let next = Infinity;
  const overdue = useOverdueChecks(connections.values());
  const rows: CheckRow[] = [...connections.values()].map((c) => {
    const deadline = calendarCheckDeadline(c);
    if (deadline > now && deadline < next) next = deadline;
    const issue =
      offersSignIn(c) &&
      (c.status === "reconnect" || c.errorCode === "token_gone" || c.errorCode === "consent_needed")
        ? t("waitingSignIn")
        : c.status === "failing" || faultToShow(c.errorCode ?? null) !== null || overdue(c)
          ? t("serverUnavailable")
          : undefined;
    return {
      id: c.id,
      name: connectionName(c, accounts),
      checkedAt: c.lastSyncedAt ? Date.parse(c.lastSyncedAt) : null,
      issue,
      live: !issue && c.status === "active" && !!c.lastSyncedAt && !c.nextPollAt,
    };
  });
  useCalendarWake(next);
  const changes: Change[] = [];
  const listed = new Set<string>();
  for (const item of events) {
    // Nothing here can become a change; skip the lookup so a quiet event's calendarId is never read.
    if (!item.stage && !item.refusals && !item.answers?.length && !item.occurrenceEdits?.length) continue;
    const calendar = calendars.find((c) => c.id === item.record.calendarId);
    if (!calendar?.shown || calendar.access === "busy") continue;
    const connection = connections.get(calendar.connectionId);
    const viewOnly = viewOnlyOf(calendar, connection);
    const add = (key: string, label: string, refusal?: Refusal, dayKey?: string) => {
      if (listed.has(key)) return;
      listed.add(key);
      changes.push({ item, key, label, refusal, dayKey, viewOnly, calendarName: calendar.name });
    };
    for (const refusal of item.refusals ?? [])
      add(refusal.key ?? refusal.writeId ?? item.record.id, e("notSaved"), refusal);
    for (const { stage, dayKey } of waitingFor(item)) {
      const id = dayKey ? item.record.id + "@" + dayKey : item.record.id;
      const status = saveStatus(
        stage,
        visible(id) || visible(item.record.id),
        connection,
        calendar.name,
        e,
        accounts,
        zone,
      );
      if (status) add(stage.at === "server" ? stage.key : id, status.text, undefined, dayKey);
    }
  }
  const busy = check?.busy ?? false;
  return (
    <SyncActivity
      header={header}
      source={{
        label: accounts("accounts.checkNow"),
        busy,
        disabled: !check,
        moving: busy || loading,
        counter: changes.length ? String(changes.length) : undefined,
        issue:
          rows.find((row) => row.issue)?.issue ??
          (changes.some((c) => c.refusal) ? e("notSaved") : undefined),
        run: () => check?.run(),
        details: (close) => (
          <>
            <CalendarChecks rows={rows} busy={busy} />
            {changes.length > 0 && (
              <div role="list">
                {changes.map((change) => (
                  <ChangeRow key={change.key} change={change} close={close} events={events} />
                ))}
              </div>
            )}
            <MenuRule />
          </>
        ),
      }}
    />
  );
}

// The open card reads the clock itself: a closed card never wakes for a minute change.
function CalendarChecks({ rows, busy }: { rows: readonly CheckRow[]; busy: boolean }) {
  const now = Date.now();
  const ages: (number | null)[] = [];
  let wake = Infinity;
  for (const row of rows) {
    if (row.checkedAt === null) {
      ages.push(null);
      continue;
    }
    const age = now - row.checkedAt;
    ages.push(age);
    if (!Number.isFinite(age) || row.live || row.issue) continue;
    const unit = age < 3_600_000 ? 60_000 : age < 86_400_000 ? 3_600_000 : 86_400_000;
    const bound = age < 0 ? row.checkedAt : now + unit - (age % unit);
    if (bound < wake) wake = bound;
  }
  useCalendarWake(wake);
  return (
    <div className="sync-details">
      {rows.map((row, i) => (
        <div className="sync-entry sync-line" key={row.id}>
          <b className="sync-name">{row.name}</b>
          <SyncStatus
            source={row.issue}
            row={{ age: ages[i], live: row.live }}
            waiting={busy}
            confirmed={false}
          />
        </div>
      ))}
    </div>
  );
}

type Change = {
  item: EventWithWrites;
  key: string;
  label: string;
  refusal?: Refusal;
  dayKey?: string;
  viewOnly: boolean;
  calendarName: string;
};

function waitingFor(item: EventWithWrites) {
  const result: { stage: CalendarStage; dayKey?: string }[] = [];
  for (const part of [...(item.answers ?? []), ...(item.occurrenceEdits ?? [])]) {
    if (part.stage) result.push({ stage: part.stage, dayKey: part.at });
  }
  if (item.stage && !result.some((part) => part.stage === item.stage)) result.push({ stage: item.stage });
  if (item.stage || item.refusals)
    for (const write of item.record.writes) {
      if (write.state !== "pending") continue;
      result.push({
        stage: {
          at: "server",
          key: write.key,
          writeId: write.id,
          wait: write.replyUnconfirmed
            ? "checking"
            : write.attempts && write.nextAttemptAt
              ? "retry"
              : "provider",
          nextAt: write.nextAttemptAt,
        },
      });
    }
  return result.filter(({ stage }) => stage.at !== "provider");
}

function ChangeRow({
  change,
  close,
  events,
}: {
  change: Change;
  close: () => void;
  events: readonly EventWithWrites[];
}) {
  const { host, commands } = useFrame();
  const choose = useChooseChange();
  const zone = useTimeZone();
  const e = useText("event");
  const t = useText("calendar");
  const locale = useLocale();
  const anchor = useRef<HTMLDivElement>(null);
  const { item, key, label, refusal, viewOnly } = change;
  const { record } = item;
  const mark = record.writes.find((write) => write.key === key);
  const act = mark?.act;
  const scope = act && "scope" in act ? act.scope : undefined;
  const first = eventTimeOf(record.start);
  const seriesKey =
    record.repeat && first ? recurrenceKeyString(recurrenceKeyOf(first, readerZones())) : null;
  // A refused first half of a following change still names its own occurrence while the master stands.
  const scopedDay =
    scope?.kind === "occurrence" ||
    (act?.kind === "calendar_event_update" &&
      scope?.kind === "following" &&
      mark?.part === 1 &&
      record.repeat &&
      !record.recurrenceId)
      ? scope?.at
      : undefined;
  const occurrence = change.dayKey ?? scopedDay ?? (record.recurrenceId || seriesKey);
  const master =
    record.recurrenceId &&
    events.find(
      ({ record: r }) => !r.recurrenceId && record.calendarId === r.calendarId && record.uid === r.uid,
    );
  const start = occurrence && !record.recurrenceId ? keyTimeOf(occurrence, first) : first;
  const span = start ? daySpanOf({ start, end: start }, zone) : null;
  const day = span?.first;
  const clock = span?.startMinute != null ? ` ${clockTime(span.startMinute, locale)}` : "";
  const ref = { event: master ? master.record.id : record.id, occurrence, day: day ?? "" };
  const review = needsWriteReview(act, refusal?.word ?? null);
  const blocked =
    viewOnly ||
    review ||
    act?.kind === "calendar_event_create" ||
    (refusal &&
      ["answer_changed", "version_stale", "earlier_refused", "answer_unverified"].includes(refusal.word));
  const { retry, discardWrite } = useWriteRecovery(host.wires.calendar, {
    recordId: record.id,
    ref,
    localRefusal: refusal && !refusal.writeId ? (refusal.key ?? undefined) : undefined,
    retryWriteId: (!blocked && refusal?.writeId) || undefined,
    replyUnconfirmed: refusal?.word === "answer_unconfirmed",
  });
  const open = () => {
    close();
    choose(key);
    if (day) commands.go({ place: "day", sub: day, open: eventRefString(ref) });
    else commands.event(ref);
  };
  const acts = [
    { label: review ? e("review") : t("openEvent"), onPress: open },
    ...[retry, discardWrite].flatMap((verb) =>
      verb
        ? [
            {
              label: verb.label,
              busy: verb.busy,
              onPress: () => {
                if (!verb.disabled && anchor.current) verb.onPress?.(anchor.current);
              },
            },
          ]
        : [],
    ),
  ];
  return (
    <div ref={anchor} data-calendar-change="">
      <WaitRow
        what={
          <>
            {record.title}
            {day ? <span className="oh-vh">{` ${dayLong(day, locale)}${clock}`}</span> : null}
            {change.calendarName ? <span className="oh-vh">{` ${change.calendarName}`}</span> : null}
          </>
        }
        why={label}
        refused={!!refusal}
        about={refusal ? e(calendarRefusalSentence(refusal.word)) : undefined}
        acts={acts}
      />
    </div>
  );
}
