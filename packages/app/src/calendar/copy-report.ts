import { deleteAudienceOf, pressAndHear, type CalendarPort } from "@ohmail/app-logic/calendar";
import type { CalendarAct } from "@ohmail/wire";
import { UNDO_MS } from "@ohmail/app-logic/press/undo-window";
import type { ToastFn } from "@ohmail/app-logic/press/report";
import type { Text } from "../text/index.js";
import { hasGuests } from "./editable-event.js";

export type CreateCopy = Extract<CalendarAct, { kind: "calendar_event_create" }>;

function unchangedCopy(port: CalendarPort, { eventId, calendarId, event }: CreateCopy) {
  const events = port.events();
  const row = events.find(({ record }) => record.id === eventId);
  if (!row || row.refusal || row.removals?.length || row.occurrenceEdits?.length || row.answers?.length)
    return;
  const live = row.record;
  if (
    live.cut ||
    live.heldBack ||
    live.status !== "confirmed" ||
    live.writes.some((mark) => mark.state === "refused" || mark.act?.kind !== "calendar_event_create") ||
    live.removedOccurrences?.length ||
    live.hiddenOccurrences?.length ||
    live.deleteMembers?.some((member) => member.at !== null || member.range) ||
    (live.repeat &&
      (live.repeat.rules.length !== 1 || live.repeat.added.length || live.repeat.excluded.length)) ||
    (live.uid &&
      events.some(
        ({ record }) => record.calendarId === calendarId && record.uid === live.uid && record.id !== eventId,
      )) ||
    live.calendarId !== calendarId ||
    live.recurrenceId ||
    hasGuests(live) ||
    live.title !== event.title ||
    live.notes !== event.notes ||
    live.place !== event.place ||
    live.busy !== event.busy ||
    live.private !== event.private ||
    live.callLink !== event.callLink ||
    live.start.kind !== event.start.kind ||
    live.start.zone !== event.start.zone ||
    live.start.value !== event.start.value ||
    live.end?.kind !== event.end.kind ||
    live.end.zone !== event.end.zone ||
    live.end.value !== event.end.value ||
    (live.repeat?.rules[0] ?? null) !== event.repeat ||
    live.alarms
      .map((a) => a.minutesBefore)
      .sort()
      .join() !== [...event.alarms].sort().join()
  )
    return;
  return live;
}

function provisional(uid: string) {
  return !uid || uid.startsWith("pending:");
}

/** Only guest-free single events on draft calendars can follow their own create in the queue. */
export function reportCopy(
  port: CalendarPort,
  act: CreateCopy,
  label: string,
  report: ToastFn,
  e: Text,
  draftCalendar = true,
) {
  const { eventId, event } = act;
  if (event.invitees.length) return report(label);
  const scope = { kind: "record" } as const;
  const initial = port.events().find(({ record }) => record.id === eventId)?.record;
  const settled = initial && !provisional(initial.uid) ? initial : null;
  const undo = () => {
    let stop: (() => void) | undefined;
    const check = () => {
      const live = unchangedCopy(port, act);
      if (!live || (settled && (live.updatedAt !== settled.updatedAt || live.uid !== settled.uid))) {
        stop?.();
        report(e("refusal.changed"));
        return;
      }
      const pending = provisional(live.uid);
      if (pending && (live.repeat || !draftCalendar)) {
        if (!stop) {
          const unsubscribe = port.subscribe(check);
          const timer = setTimeout(() => {
            unsubscribe();
            report(e("refusal.unknown"));
          }, 60_000);
          stop = () => {
            clearTimeout(timer);
            unsubscribe();
          };
        }
        return;
      }
      stop?.();
      const audience =
        live.repeat && live.deleteMembers && deleteAudienceOf(live.deleteMembers, scope)?.audience;
      void pressAndHear(port, {
        kind: "calendar_event_delete",
        eventId,
        base: pending ? new Date(0).toISOString() : live.updatedAt,
        scope,
        ...(live.repeat && { audience: audience || { organizer: null, guests: [] } }),
      }).then(
        (heard) => {
          if (heard.say) report(e(heard.say));
        },
        () => report(e("refusal.unknown")),
      );
    };
    check();
  };
  report(label, { action: e("undoDelete"), duration: UNDO_MS, onAction: undo });
}
