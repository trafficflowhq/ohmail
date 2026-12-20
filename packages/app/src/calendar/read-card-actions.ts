import { useMailPatterns } from "./patterns.js";
import { useRef, useState } from "react";
import { pressAndHear, type CalendarEventRecord, type CalendarPort } from "@ohmail/app-logic/calendar";
import type { InvitationActions } from "../invitations/EventAnswers.js";
import type { PanelVerb } from "@ohmail/ui/mail";
import { useCalendarMirror, useSetupPort } from "../calsetup/index.js";
import { useFrame, useReport } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useCalendarOwnAddresses } from "./own-addresses.js";
import { isEmailAddress } from "@ohmail/app-logic/writing/compose";
import { useText, useTimeZone } from "../text/index.js";
import { useOpenNewDraft } from "./draft-undo.js";
import { useSharedCalendarSettings } from "../calsettings/settings-read.js";
import { draftForDuplicate } from "./edit-draft.js";
import { canCopyEvent, copyCalendar } from "./event-copy.js";
import type { editableEvent } from "./editable-event.js";
import { draftCalendars } from "./event-draft.js";
import { useEventRemoval } from "./use-event-removal.js";
import type { CalendarEventFace } from "./faces.js";

export function useReadCardActions(
  port: CalendarPort | typeof NONE,
  event: CalendarEventFace,
  current: ReturnType<typeof editableEvent>,
  enabled: boolean,
  reply?: InvitationActions,
) {
  const t = useText("calendar");
  const settings = useText("calsettings");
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
            void setCalendar(calendar.id, { shown: false }).catch(() => report(settings("notSaved"))),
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
  const catalogued = event.viewOnly
    ? record.organizer && [record.organizer]
    : outside && record.organizer
      ? [record.organizer, ...record.invitees]
      : record.invitees;
  const addresses = new Set(own.map((address) => address.trim().toLowerCase()));
  const to = (catalogued ?? []).flatMap(({ address }) => {
    const key = address.trim().toLowerCase();
    if (addresses.has(key) || !isEmailAddress(address)) return [];
    addresses.add(key);
    return [address];
  });
  if (!to.length) return undefined;
  return {
    id: "writeGuests",
    label: t(event.viewOnly ? "actions.emailOrganizer" : "actions.writeGuests"),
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

type RecoveryEvent = Pick<
  CalendarEventFace,
  "recordId" | "ref" | "localRefusal" | "retryWriteId" | "replyUnconfirmed" | "repliesUnsupported"
>;

export function useWriteRecovery(
  port: CalendarPort | typeof NONE,
  event: RecoveryEvent,
): { retry?: PanelVerb; discardWrite?: PanelVerb } {
  const calendar = useText("calendar");
  const t = useText("invitations");
  const e = useText("event");
  const report = useReport();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const patterns = useMailPatterns();
  const key = event.localRefusal;
  if (patterns && port !== NONE && port.letGo && key)
    return {
      discardWrite: {
        id: "discardWrite",
        label: e("letGo"),
        icon: "x",
        rank: 0,
        disabled: busy,
        onPress: () => {
          if (sending.current) return;
          sending.current = true;
          setBusy(true);
          void port
            .letGo?.(key)
            .catch(() => report(e("refusal.unknown")))
            .finally(() => {
              sending.current = false;
              setBusy(false);
            });
        },
      },
    };
  const writeId = event.retryWriteId;
  const resendReply = event.replyUnconfirmed === true;
  if (
    port === NONE ||
    !writeId ||
    port
      .events()
      .some(
        ({ record }) =>
          record.id === event.recordId &&
          record.writes.some(
            ({ id, act }) => id === writeId && act?.kind === "calendar_event_move" && act.copyThenRemove,
          ),
      )
  )
    return {};
  const run = async (dismiss: boolean) => {
    if (
      sending.current ||
      !port.events().some((item) => {
        const occurrence =
          item.record.id === event.ref.event
            ? item.answers?.find(
                ({ at, refusedWriteId }) => at === event.ref.occurrence && refusedWriteId === writeId,
              )
            : undefined;
        const refusal =
          occurrence?.refusal ??
          (patterns && item.record.id === event.recordId
            ? item.refusals?.find((r) => r.writeId === writeId)?.word
            : undefined) ??
          (item.record.id === event.recordId && item.refusedWriteId === writeId ? item.refusal : null);
        return (
          refusal !== null &&
          refusal !== "version_stale" &&
          // An answer can change after render. Leave the conflict for the next card.
          refusal !== "answer_changed" &&
          refusal !== "earlier_refused" &&
          (refusal === "answer_unconfirmed") === resendReply
        );
      })
    )
      return;
    sending.current = true;
    setBusy(true);
    try {
      const heard = await pressAndHear(
        port,
        dismiss
          ? { kind: "calendar_write_dismiss", writeId }
          : {
              kind: "calendar_write_retry",
              writeId,
              ...(resendReply && { resendReply: true as const }),
            },
      );
      if (heard.say) report(e(heard.say));
    } catch {
      report(e("refusal.unknown"));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const retry: PanelVerb = {
    id: "retry",
    label: resendReply ? e("sendReplyAgain") : t("sendAgain"),
    kind: "ink",
    icon: "pull",
    rank: 0,
    busy,
    disabled: busy,
    onPress: () => run(false),
  };
  // An unconfirmed invitation reply has its own explicit resend flow.
  if (resendReply) return { retry };
  const discardWrite: PanelVerb = {
    id: "discardWrite",
    label: patterns ? e("letGo") : calendar("edit.discard"),
    icon: "x",
    rank: 0,
    disabled: busy,
    onPress: () => run(true),
  };
  return event.repliesUnsupported ? { discardWrite } : { retry, discardWrite };
}
