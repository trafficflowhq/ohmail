import { useLayoutEffect, useRef } from "react";
import { pressAndHear, type CalendarEventRecord } from "@ohmail/app-logic/calendar";
import { useFrame, useReport } from "../frame/commands.js";
import { useText } from "../text/index.js";
import { useResultText } from "../text/use-result-text.js";
import type { CalendarSurfaceProps } from "./CalendarBody.js";
import { reportCopy, type CreateCopy } from "./copy-report.js";
import { useOpenNewDraft } from "./draft-undo.js";
import { sharedCalDav } from "./editable-event.js";
import { draftForDuplicate } from "./edit-draft.js";
import { canCopyEvent, copyCalendar, copyFields, type Shift } from "./event-copy.js";
import { draftCalendars } from "./event-draft.js";
import type { CalendarEventFace } from "./faces.js";
import { repeatRefusal } from "./repeat.js";

export function useCopyEvent({ port, sources, settings, zone, zones }: CalendarSurfaceProps) {
  const { host } = useFrame();
  const t = useText("calendar");
  const e = useText("event");
  const tWords = useResultText(t);
  const eWords = useResultText(e);
  const report = useReport();
  const draft = useOpenNewDraft(port);
  const active = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    active.current = Symbol();
    return () => {
      active.current = null;
    };
  }, [port, host.engine]);
  const source = (face: CalendarEventFace, series = false, snapshot?: CalendarEventRecord) => {
    const id = series ? face.ref.event : face.recordId;
    const record = sources.events.find((item) => item.record.id === id)?.record;
    const calendar = sources.calendars.find((c) => c.id === record?.calendarId);
    if (
      !record ||
      !canCopyEvent(record, calendar) ||
      (snapshot &&
        (record.uid !== snapshot.uid ||
          record.calendarId !== snapshot.calendarId ||
          !canCopyEvent(snapshot, calendar))) ||
      face.viewOnlyReason === "busy" ||
      (series && record.repeat?.rules.length !== 1)
    )
      return;
    return snapshot ?? record;
  };
  const create = async (act: CreateCopy, destinationName: string | null, draftCalendar: boolean) => {
    const ticket = active.current;
    try {
      const heard = await pressAndHear(port, act);
      if (!ticket || ticket !== active.current) return;
      const label =
        destinationName === null
          ? tWords.current("actions.copyCreated")
          : tWords.current("actions.copySavedIn", { calendar: destinationName });
      if (heard.verdict?.kind === "refused") return report(eWords.current(heard.say!));
      reportCopy(port, act, label, report, eWords.current, draftCalendar);
      if (heard.verdict?.kind === "taken" && heard.verdict.write?.state === "pending")
        port.watchLateRefusal?.(heard.key);
    } catch {
      if (ticket && active.current === ticket) report(eWords.current("refusal.unknown"));
    }
  };
  const copy = (face: CalendarEventFace, shift: Shift, series = false, snapshot?: CalendarEventRecord) => {
    const record = source(face, series, snapshot);
    if (!record) return report(e("refusal.changed"));
    const writable = draftCalendars(sources.calendars, sources.connections);
    const target = copyCalendar(record.calendarId, writable, settings.newEventsCalendarId);
    if (!target) return report(e("refusal.readOnly"));
    const fields = copyFields(record, face, series, shift, zone, zones);
    if (!fields) return report(e("refusal.changed"));
    const connection = sources.connections.get(target.connectionId);
    const redirected = target.id !== record.calendarId;
    if (
      record.invitees.length ||
      repeatRefusal(fields.repeat, fields.start, connection?.repeatShapes, t) ||
      (connection?.provider === "microsoft" && fields.alarms.length > 1)
    ) {
      if (redirected) report(t("actions.copyCalendar", { calendar: target.name }));
      draft(draftForDuplicate(record, face, zone, fields), target.id);
      return;
    }
    void create(
      {
        kind: "calendar_event_create",
        eventId: port.newId(),
        calendarId: target.id,
        event: fields,
        ...(fields.repeat && { repeatSelected: true }),
      },
      redirected ? target.name : null,
      target.access === "owner" || sharedCalDav(target.access, connection),
    );
  };
  return { source, copy };
}
