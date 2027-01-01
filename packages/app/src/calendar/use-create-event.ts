import { hasCalendarCapabilities } from "@ohmail/app-logic/calendar/offers";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  pressAndHear,
  readerZones,
  sentenceOf,
  viewOnlyOf,
  type CalendarAct,
  type CalendarConnectionRecord,
  type CalendarPort,
  type CalendarRecord,
  type CalendarVerdict,
} from "@ohmail/app-logic/calendar";
import { wayOfConnection } from "@ohmail/app-logic/calendar/setup";
import { useSetupPort } from "../calsetup/index.js";
import { NONE } from "../host/index.js";
import { useMonthDraftRange } from "../month/MonthRunScope.js";
import type { Route } from "../frame/contract.js";
import { useFrame, useReport } from "../frame/commands.js";
import { useLocale, useText, useTimeZone } from "../text/index.js";
import type { NewEventDraft } from "./draft-entry.js";
import { useRefusedDraft } from "./draft-undo.js";
import { fieldsOfDraft } from "./event-draft.js";
import { closeEventDraft, fadeRejectedEvent } from "./event-save-motion.js";
import { eventWhen, guestNames } from "./event-words.js";
import { calendarViewWords } from "./use-agenda-panel.js";
import { calendarOffers, sharedCalDav } from "./editable-event.js";
import { reportCopy } from "./copy-report.js";
import { repeatRefusal } from "./repeat.js";

export function useCreateEvent(
  port: CalendarPort,
  card: RefObject<HTMLDivElement | null>,
  clearStored: () => void,
) {
  const { host, commands, route } = useFrame();
  const e = useText("event");
  const t = useText("calendar");
  const zone = useTimeZone();
  const finish = useFinishCreatedEvent(port, card, zone, clearStored);
  const request = useRef<symbol | null>(null);
  const committed = useRef(false);
  const [eventId] = useState(() => port.newId());
  /* What had the focus when the editor was asked for, read as the editor mounts and before its title takes the focus
     (the draft's own layout effect runs after this one): it gets the focus back when the editor closes. */
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const doc = card.current?.ownerDocument;
    const active = doc?.activeElement as HTMLElement | null | undefined;
    opener.current = active && active !== doc?.body ? active : null;
  }, [card]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const create = async (draft: NewEventDraft, target?: CalendarRecord, replaceWriteId?: string) => {
    if (request.current || !target) return;
    const actual = host.engine.store.get<CalendarRecord>("calendar", target.id);
    const connection =
      actual && host.engine.store.get<CalendarConnectionRecord>("calendar_connection", actual.connectionId);
    if (!actual || viewOnlyOf(actual, connection)) {
      setFailure(e("refusal.readOnly"));
      return;
    }
    const dav = connection?.provider === "caldav";
    if (!calendarOffers(connection, actual, "guests") && draft.invitees?.length) {
      setFailure(e("fault.inviteesUnsupported"));
      return;
    }
    const event = fieldsOfDraft(draft, actual, draft.zone ?? zone);
    if (!event) return;
    const badRule = repeatRefusal(event.repeat, event.start, connection?.repeatShapes, t);
    if (badRule) {
      setFailure(badRule);
      return;
    }
    if (event.callLink && !calendarOffers(connection, actual, "call_link")) {
      setFailure(e("fault.notAllowed"));
      return;
    }
    if (
      !calendarOffers(connection, actual, "reminders_many") &&
      ((hasCalendarCapabilities(connection) ? event : draft).alarms?.length ?? 0) > 1
    ) {
      setFailure(e("fault.notAllowed"));
      return;
    }
    const ticket = Symbol();
    request.current = ticket;
    setBusy(true);
    try {
      const act = {
        kind: "calendar_event_create",
        eventId,
        calendarId: actual.id,
        ...(event.repeat && { repeatSelected: true }),
        event: {
          ...event,
          invitees: (draft.invitees ?? []).flatMap(({ address, name, role }) =>
            role === "required" || role === "optional" ? [{ address, name, role }] : [],
          ),
        },
      } satisfies CalendarAct;
      const result = await finish(
        act,
        draft,
        {
          dav,
          hidden: actual.shown ? undefined : actual.name,
          draftCalendar: actual.access === "owner" || sharedCalDav(actual.access, connection),
          iCloud: connection !== undefined && wayOfConnection(connection) === "icloud",
          replaceWriteId,
        },
        () => request.current === ticket,
        () => {
          committed.current = true;
        },
      );
      if (request.current === ticket && result) setFailure(result);
    } catch {
      if (request.current === ticket) setFailure(e("refusal.unknown"));
    } finally {
      if (request.current === ticket) {
        request.current = null;
        setBusy(false);
      }
    }
  };
  const close = () => {
    if (!request.current) {
      clearStored();
      commands.go(draftHome(route), { history: "dismiss-dialog" });
      // Opened by its key with nothing focused: the focus goes to New event, where a press would have opened it.
      const back = opener.current?.isConnected
        ? opener.current
        : card.current?.ownerDocument.querySelector<HTMLElement>("[data-new-event] button");
      back?.focus({ preventScroll: true });
    }
  };
  return { eventId, create, close, request, committed, busy, failure, setFailure };
}

function draftHome({ place, sub, words }: Route) {
  return { place, sub, words: calendarViewWords(words) };
}

/** The words stay in the open editor, so the copy this device kept lets go and the event is not kept twice. */
function refusedInEditor(
  port: CalendarPort,
  act: Extract<CalendarAct, { kind: "calendar_event_create" }>,
  refusal: CalendarVerdict,
): string | null {
  port.forgetUnsentCreate?.(act.eventId);
  return sentenceOf(act, refusal);
}

function useFinishCreatedEvent(
  port: CalendarPort,
  card: RefObject<HTMLDivElement | null>,
  zone: string,
  clearStored?: () => void,
) {
  const { commands, route } = useFrame();
  const { phoneDay, setPhoneDay } = useMonthDraftRange();
  const recover = useRefusedDraft(port);
  const t = useText("calendar");
  const e = useText("event");
  const locale = useLocale();
  const report = useReport();
  const setup = useSetupPort();
  return async (
    act: Extract<CalendarAct, { kind: "calendar_event_create" }>,
    draft: NewEventDraft,
    options: {
      hidden?: string;
      dav: boolean;
      draftCalendar: boolean;
      iCloud: boolean;
      replaceWriteId?: string;
    },
    active: () => boolean,
    commit: () => void,
  ) => {
    const finish = () => {
      commit();
      if (options.hidden !== undefined) {
        const name = options.hidden;
        const failed = () => report(t("create.notShown", { name }));
        if (setup === NONE || setup.setCalendar === NONE) failed();
        else
          void setup
            .setCalendar(act.calendarId, { shown: true })
            .then(() => report(t("create.shown", { name })), failed);
      }
      clearStored?.();
      closeEventDraft(card.current, act.eventId);
      if (phoneDay) setPhoneDay?.(draft.day);
      commands.go(draftHome(route), { replace: true });
    };
    const dismissReplaced = () => {
      if (options.replaceWriteId) {
        void pressAndHear(port, { kind: "calendar_write_dismiss", writeId: options.replaceWriteId }).then(
          ({ verdict, say }) => {
            if (verdict?.kind === "refused" && say) report(e(say));
          },
          () => report(e("refusal.unknown")),
        );
      }
    };
    const reportAdded = () => {
      if (draft.copied && !act.event.invitees.length)
        return reportCopy(port, act, t("actions.copyCreated"), report, e, options.draftCalendar);
      if (options.hidden !== undefined && !draft.invitees?.length) return;
      const guests = (draft.invitees ?? []).map(({ name, address }) => name || address);
      if (guests.length && !options.iCloud)
        return report(e("taken.invitationAudience", { guests: guestNames(guests, locale, t) }));
      const when = eventWhen(act.event, zone, readerZones(), locale);
      const said = when ? t("create.added", { title: act.event.title, when }) : e("taken.create");
      reportCopy(port, act, said, report, e, options.draftCalendar);
    };
    if (!port.watchCreate) {
      const heard = await pressAndHear(port, act);
      if (!active()) return null;
      if (heard.verdict?.kind === "refused") return e(heard.say!);
      if (heard.verdict?.kind === "taken") {
        dismissReplaced();
        reportAdded();
      } else if (heard.say) report(e(heard.say));
      finish();
      return null;
    }

    const { key } = await port.press(act);
    // A CalDAV create stays in its editor until the first device flush can rule out a local refusal.
    // Provider settlement of a queued write still happens in the background.
    if (options.dav) await port.flush();
    if (!active()) return null;
    const immediate = port.verdict(key);
    const hasProviderDraft =
      immediate?.kind === "refused" &&
      options.dav &&
      port
        .events()
        .some(
          ({ record }) => record.id === act.eventId && record.writes.some(({ key: mark }) => mark === key),
        );
    if (immediate?.kind === "refused" && !hasProviderDraft) return e(refusedInEditor(port, act, immediate)!);
    const view = card.current?.closest<HTMLElement>(".cal-body-view") ?? null;
    finish();
    let refused = false;
    port.watchCreate(
      act.eventId,
      key,
      (verdict, writeId) => {
        refused = true;
        if (!options.dav) fadeRejectedEvent(view, act.eventId);
        recover({ kind: "new", draft, calendar: act.calendarId }, act, verdict, writeId, options.dav);
      },
      options.replaceWriteId ? dismissReplaced : undefined,
    );
    const afterFlush = () => {
      const result = port.verdict(key);
      if (
        !refused &&
        result?.kind !== "refused" &&
        ((draft.copied && !act.event.invitees.length) ||
          (result?.kind === "taken" && (!options.iCloud || result.write?.state !== "pending")))
      )
        reportAdded();
    };
    if (options.dav) afterFlush();
    else void port.flush().then(afterFlush, () => {});
    return null;
  };
}
