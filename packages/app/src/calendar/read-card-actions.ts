import { useRef } from "react";
import type { CalendarEventRecord, CalendarPort } from "@ohmail/app-logic/calendar";
import type { InvitationActions } from "../invitations/EventAnswers.js";
import type { PanelVerb } from "@ohmail/ui/mail";
import { useCalendarMirror, useSetupPort } from "../calsetup/index.js";
import { useFrame, useReport } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useCalendarOwnAddresses } from "./own-addresses.js";
import { isEmailAddress } from "@ohmail/app-logic/writing/compose";
import { wireAddress } from "@ohmail/app-logic/text/idn";
import { useText, useTimeZone } from "../text/index.js";
import { useResultLookup } from "../text/reader.js";
import { useOpenNewDraft } from "./draft-undo.js";
import { useSharedCalendarSettings } from "../calsettings/settings-read.js";
import { draftForDuplicate } from "./edit-draft.js";
import { canCopyEvent, copyCalendar } from "./event-copy.js";
import type { editableEvent } from "./editable-event.js";
import { draftCalendars } from "./event-draft.js";
import { useEventRemoval } from "./use-event-removal.js";
import type { CalendarEventFace } from "./faces.js";
import { useWriteRecovery } from "./write-recovery.js";

export function useReadCardActions(
  port: CalendarPort | typeof NONE,
  event: CalendarEventFace,
  current: ReturnType<typeof editableEvent>,
  enabled: boolean,
  reply?: InvitationActions,
) {
  const t = useText("calendar");
  const settings = useText("calsettings");
  const lookup = useResultLookup();
  const report = useReport();
  const setup = useSetupPort();
  const mirror = useCalendarMirror();
  const zone = useTimeZone();
  const preferred = useSharedCalendarSettings()?.said?.newEventsCalendarId;
  const duplicateDraft = useOpenNewDraft(port);
  const { plan } = useFrame();
  const recovery = useWriteRecovery(port, event);
  const inlineRecovery =
    enabled && plan.device === "phone" && recovery.discardWrite
      ? recovery.retry
        ? [recovery.retry, recovery.discardWrite]
        : [recovery.discardWrite]
      : undefined;
  const record =
    port === NONE ? undefined : port.events().find((item) => item.record.id === event.recordId)?.record;
  const calendar = mirror?.calendars.find((item) => item.id === record?.calendarId);
  const visible = enabled && calendar?.shown && calendar.access !== "busy" ? record : undefined;
  const mail = useCalendarEventMail(visible, event);
  const removal = useEventRemoval(port, event, visible, reply);
  const target =
    enabled && mirror && record && canCopyEvent(record, calendar)
      ? copyCalendar(
          record.calendarId,
          draftCalendars(mirror.calendars, new Map(mirror.connections.map((item) => [item.id, item]))),
          preferred,
        )
      : null;
  const duplicate =
    target && record
      ? () => {
          const original = current?.exception ?? record;
          if (target.id !== record.calendarId) report(t("actions.copyCalendar", { calendar: target.name }));
          duplicateDraft(draftForDuplicate(original, event, zone), target.id);
        }
      : undefined;
  const setCalendar = setup === NONE ? NONE : setup.setCalendar;
  const hide: PanelVerb | undefined =
    enabled && event.viewOnly && calendar?.shown && setCalendar !== NONE
      ? {
          id: "hideCalendar",
          label: t("actions.hideCalendar"),
          icon: "x",
          onPress: () =>
            void setCalendar(calendar.id, { shown: false }).catch(() =>
              report((lookup?.current("calsettings") ?? settings)("notSaved")),
            ),
        }
      : undefined;
  return {
    duplicate,
    hide,
    mail,
    ...removal,
    inlineRecovery,
    ...(enabled && !inlineRecovery ? recovery : {}),
  };
}

export function useCalendarEventMail(
  record: CalendarEventRecord | undefined,
  event: CalendarEventFace | undefined,
): PanelVerb | undefined {
  const { commands, host } = useFrame();
  const own = useCalendarOwnAddresses();
  const t = useText("calendar");
  const refusal = useText("viewError");
  const report = useReport();
  const pairing = useRef(false);
  const entry = host.features.calendar;
  const outside = entry === NONE ? undefined : entry.writeGuests;
  if (
    (host.capabilities.products !== "both" && !outside) ||
    !event ||
    !own ||
    !record ||
    record.cut ||
    record.heldBack ||
    event.state === "off"
  )
    return undefined;
  // A sign-in that waits makes the person's own calendar view-only without a reason; its letter still goes to the guests.
  const elsewhere = event.viewOnlyReason !== undefined;
  const catalogued = elsewhere
    ? record.organizer && [record.organizer]
    : outside && record.organizer
      ? [record.organizer, ...record.invitees]
      : record.invitees;
  /* Every address is brought into the form it is mailed in before it is checked and handed on, and the
     own addresses too, so one address is not written to in two spellings. Comparisons read it in low case. */
  const wire = (address: string) => wireAddress(address.trim());
  const keyOf = (address: string) => wire(address).toLowerCase();
  const addresses = new Set(own.map(keyOf));
  const to = (catalogued ?? []).flatMap(({ address }) => {
    const mailed = wire(address);
    const key = mailed.toLowerCase();
    if (addresses.has(key) || !isEmailAddress(mailed)) return [];
    addresses.add(key);
    return [mailed];
  });
  if (!to.length) return undefined;
  return {
    id: "writeGuests",
    label: t(elsewhere ? "actions.emailOrganizer" : "actions.writeGuests"),
    icon: "mail",
    rank: 4,
    onPress: () => {
      if (!outside) return commands.write({ to, cc: [], bcc: [], subject: record.title, body: "" });
      if (pairing.current) return;
      pairing.current = true;
      void outside(to, record.title.replace(/[\r\n]+/g, " ").slice(0, 998))
        .catch(() => report(refusal("tryAgain")))
        .finally(() => {
          pairing.current = false;
        });
    },
  };
}
