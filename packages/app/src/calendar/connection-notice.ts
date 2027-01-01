import { calendarNoticesKey, usePersistedIdSet } from "@ohmail/app-logic/storage/persisted-ui";
import { useMailPatterns } from "./patterns.js";
import { use, useCallback, useState, useSyncExternalStore } from "react";
import { NOTICE_DELAY_MS } from "@ohmail/app-logic/mail-state/mail-state";
import { MailStateContext } from "@ohmail/app-logic/mail-state/mail-state-binding";
import { wayOfConnection } from "@ohmail/app-logic/calendar/setup";
import { hasVisibleName } from "@ohmail/app-logic/text/idn";
import type { CalendarConnectionRecord } from "@ohmail/wire";
import { useFrame, useNotice } from "../frame/commands.js";
import { useText } from "../text/index.js";
import { useCheckDeadline as useCalendarWake } from "../frame/use-check-deadline.js";
import { NONE } from "../host/index.js";

export { useCalendarWake };

/** First millisecond past the grace period for a scheduled check that has not succeeded. */
export function calendarCheckDeadline(connection: CalendarConnectionRecord): number {
  if (connection.status !== "active" || !connection.nextPollAt) return Infinity;
  const due = Date.parse(connection.nextPollAt);
  if (!Number.isFinite(due) || Date.parse(connection.lastSyncedAt ?? "") >= due) return Infinity;
  return due + NOTICE_DELAY_MS + 1;
}

/**
 * Which accounts missed a check. Said only once this device has a complete answer from after the check fell due:
 * until then the rows are old, not the account. Beside Cloud a desktop's window is always up to date with the copy
 * on the computer, so there the copy's own last answer counts.
 */
export function useOverdueChecks(
  connections: Iterable<CalendarConnectionRecord>,
): (connection: CalendarConnectionRecord) => boolean {
  const { host } = useFrame();
  const { engine } = host;
  const beside = host.reads.copyAge !== NONE;
  const copy = beside ? use(MailStateContext) : null;
  const deadlines = [...connections].map(calendarCheckDeadline);
  const read = () => {
    const now = Date.now();
    const passed = deadlines.filter((at) => at <= now);
    if (passed.length === 0) return -Infinity;
    const heard = Date.parse((beside ? copy?.freshness : engine.freshness())?.asOf ?? "");
    return Math.max(-Infinity, ...passed.filter((at) => at <= heard));
  };
  const subscribe = useCallback((changed: () => void) => engine.subscribe(changed), [engine]);
  const past = useSyncExternalStore(subscribe, read, read);
  return (connection) => calendarCheckDeadline(connection) <= past;
}

/**
 * The name a person knows an account by: its own, else the server it reads (a CalDAV server or a subscription), else
 * its way. A connection that never synced has no name of its own yet.
 */
export function connectionName(
  connection: CalendarConnectionRecord,
  t: (key: `way.${ReturnType<typeof wayOfConnection>}`) => string,
): string {
  const own = connection.label.trim();
  if (hasVisibleName(own)) return own;
  const way = wayOfConnection(connection);
  return ((way === "caldav" || way === "ics") && connection.serverHost) || t(`way.${way}`);
}

/** The server refuses a check of an account whose sign-in ended or that is on its way out. */
export function canBeChecked(connection: Pick<CalendarConnectionRecord, "status">): boolean {
  return connection.status !== "reconnect" && connection.status !== "removing";
}

/** A subscription reads an address and never signs in: only the other ways have a sign-in to ask for. */
export function offersSignIn(connection: Pick<CalendarConnectionRecord, "provider">): boolean {
  return connection.provider !== "ics";
}

function failureDeadline(connection: CalendarConnectionRecord): number {
  if (connection.status !== "failing") return Infinity;
  if (connection.provider === "caldav") return -Infinity;
  return connection.errorCode === null ? Infinity : Date.parse(connection.updatedAt) + NOTICE_DELAY_MS;
}

export function useCalendarConnectionNotice(
  sources: { readonly connections: ReadonlyMap<string, CalendarConnectionRecord> },
  enabled: boolean,
) {
  const { commands, host } = useFrame();
  const preview = useMailPatterns();
  const scope = host.session.scope;
  const kept = usePersistedIdSet(preview && scope ? calendarNoticesKey(scope) : null);
  const t = useText("calsettings");
  const tf = useText("frame");
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const connections = enabled ? [...sources.connections.values()] : [];
  const overdue = useOverdueChecks(connections);
  const now = Date.now();
  const next = Math.min(
    ...connections.flatMap((c) => [calendarCheckDeadline(c), failureDeadline(c)]).filter((at) => at > now),
  );
  useCalendarWake(next);
  /* Every account that has something to say, the most pressing first. A hidden notice lets the next one through. */
  const issues = [
    ...connections
      .filter(
        (c) =>
          c.status === "reconnect" ||
          (c.status !== "removing" && (c.errorCode === "consent_needed" || c.errorCode === "token_gone")),
      )
      .map((c) => ({
        issue: c,
        title: offersSignIn(c) ? ("accounts.noticeSignIn" as const) : ("accounts.noticeConnection" as const),
        at: c.updatedAt,
      })),
    ...connections
      .filter((c) => failureDeadline(c) <= now)
      .map((c) => ({ issue: c, title: "accounts.noticeConnection" as const, at: c.updatedAt })),
    ...connections
      .filter(overdue)
      .map((c) => ({ issue: c, title: "accounts.noticeOverdue" as const, at: c.nextPollAt })),
  ]
    .map((one) => ({ ...one, id: `${one.issue.id}:${one.title}:${one.at}` }))
    .filter((one) => !(preview ? kept : hidden).has(one.id));
  useNotice(
    (preview ? issues : issues.slice(0, 1)).map((shown) => {
      const issue = shown.issue;
      return {
        kind: shown.title === "accounts.noticeSignIn" ? "calendarSignIn" : "calendarConnection",
        id: preview ? shown.id : issue.id,
        hot: true,
        title: t(shown.title, { name: connectionName(issue, t) }),
        acts: [
          {
            label: t("accounts.openCalendars"),
            actionId: "accounts.openCalendars",
            onPress: () =>
              commands.go({
                place: "calsettings",
                sub: "calaccounts",
                words: { account: issue.id },
              }),
          },
          {
            label: tf("notice.hide"),
            actionId: "notice.hide",
            kind: "quiet",
            onPress: () =>
              preview ? kept.set(shown.id, true) : setHidden((was) => new Set(was).add(shown.id)),
          },
        ],
      };
    }),
  );
}
