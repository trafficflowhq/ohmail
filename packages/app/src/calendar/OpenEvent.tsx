import { useMailPatterns } from "./patterns.js";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  calendarRefusalSentence,
  type CalendarEventRecord,
  type CalendarPort,
  type ZoneSource,
} from "@ohmail/app-logic/calendar";
import { AnswerSwitch, EventCard, type AnswerSwitchProps } from "@ohmail/ui/calendar";
import type { PanelVerb } from "@ohmail/ui/mail";
import { EventAnswers, type InvitationActions } from "../invitations/EventAnswers.js";
import { NONE, type HostContract } from "../host/index.js";
import { useFrame } from "../frame/commands.js";
import { useLocale, useText, useTimeZone, type Text } from "../text/index.js";
import { useCalendarOwnAddresses } from "./own-addresses.js";
import { useDraftRestore } from "./draft-undo.js";
import { EditEvent } from "./EditEvent.js";
import { FailedCreate } from "./FailedCreate.js";
import {
  eventTags,
  eventTimeRestriction,
  readCardDetails,
  renderCardFoot,
  useOpenEventPlacement,
} from "./event-card-details.js";
import {
  editableEvent,
  eventOwned,
  eventMoveOptions,
  onSharedCalDav,
  removableEvent,
  type EditableEvent,
} from "./editable-event.js";
import { useEventCall } from "./event-call.js";
import type { CalendarEventFace } from "./faces.js";
import type { EventActions } from "./use-event-actions.js";
import { useMaps } from "./use-place-suggestions.js";
import { useEventCardMenu } from "./event-card-menu.js";
import { useEventCardRows } from "./event-card-rows.js";
import { useEventCardActions } from "./use-event-card-actions.js";
import { useEventLetters } from "./use-event-letters.js";
import { useReadCardActions } from "./read-card-actions.js";
import { useOverlapTags } from "./overlap-tags.js";
import { proposalDetails } from "./proposal-card.js";
import { calendarInterval } from "./event-words.js";
import { PendingInvitationControls, type PendingInvitationDetails } from "../reader/InvitationLetterCard.js";
import {
  editIsAlreadySaved,
  eventEditDraftKey,
  readEventEditDraft,
  type EditRecovery,
} from "./kept-event-edit.js";

interface OpenEventProps {
  readonly event: CalendarEventFace;
  readonly events?: readonly CalendarEventFace[];
  readonly beside?: readonly CalendarEventFace[];
  readonly zones: ZoneSource;
  readonly today: string;
  readonly actions: EventActions;
  readonly editNext?: RefObject<string | null>;
  readonly reply?: InvitationActions;
}

export function OpenEvent(props: OpenEventProps) {
  const invitation = props.event.invitation;
  return invitation ? (
    <PendingInvitationControls
      invitation={invitation}
      render={(pending) => (
        <OpenEventCard {...props} event={pending.event ?? props.event} pending={pending} />
      )}
    />
  ) : (
    <OpenEventCard {...props} />
  );
}
function OpenEventCard(props: OpenEventProps & { pending?: PendingInvitationDetails }) {
  const { event, events, beside, zones, today, actions, editNext, reply, pending } = props;
  const { plan, commands, host } = useFrame();
  const port = host.wires.calendar;
  const t = useText("calendar");
  const { known, allowed, current } = useStoredEdit(event);
  const { removal, removalQuestion, readActions, invited, call, rows, proposal, maps, otherActions } =
    useReadEventContent({ event, events, today, actions, reply, pending, host, current, known, t });
  const { editing, begin, end, beforeRestore, storageKey } = useEventEditor(event, port, allowed, editNext);
  const locale = useLocale();
  const zone = useTimeZone();
  const { card, seat, bridge, finish } = useOpenEventPlacement(
    event,
    plan.device === "phone",
    !!pending,
    editing?.revision,
    end,
  );
  const when = calendarInterval(event, zone, zones, today, locale, t);
  const { back, edit } = useReaderControls(event, !!current, begin);
  const removable =
    port !== NONE && !event.failedCreate ? removableEvent(host, port, event, known, zones) : null;
  const move = eventMoveOptions(host, current, invited);
  const { blocked, onKeyDown, panel, toolbar, menu, items } = useEventCardActions({
    event,
    actions,
    edit,
    remove: event.state === "off" ? undefined : removal,
    invited,
    ...readActions,
    join: call?.join,
    removable,
    ...move,
  });
  const readMenu = useEventCardMenu({
    ...{ event, port, actions, zones, reply, edit, removal, removable, blocked, otherActions },
  });
  const inEditor =
    editing !== null && editing.port === port && editing.engine === host.engine && current !== null;
  const conflicts = useOverlapTags(inEditor ? undefined : event, events, zone, zones, t, beside);
  if (inEditor) {
    return (
      <>
        <EditEvent
          card={card}
          placement={seat?.card}
          scopeAnchor={seat?.anchor}
          key={editing.revision}
          {...{ beforeRestore, storageKey }}
          port={editing.port}
          actionItems={items.filter(({ id }) => id !== "move")}
          move={{
            ...move,
            blocked,
            start: (target, anchor) => actions.start(event, { kind: "calendar", target }, anchor),
          }}
          connection={current.connection}
          original={editing.record}
          exception={editing.exception}
          allowed={allowed}
          calendar={current.calendar}
          face={event}
          when={when}
          today={today}
          recovered={editing.recovered}
          finish={finish}
        />
        {bridge}
        {menu}
      </>
    );
  }
  return (
    <>
      <EventCard
        ref={card}
        {...seat?.card}
        frame={plan.device === "phone" ? "sheet" : "card"}
        back={back}
        neutralHead={invited && plan.device !== "phone"}
        onKeyDown={onKeyDown}
        keyShortcuts={
          edit && event.start.kind === "date" && event.end.kind === "date"
            ? "Alt+Shift+ArrowLeft Alt+Shift+ArrowRight Control+Alt+Shift+ArrowLeft Control+Alt+Shift+ArrowRight"
            : undefined
        }
        answers={
          pending?.answers ??
          proposal.answers ??
          renderEventAnswers(port, event, t, removal, reply, proposal.propose)
        }
        headActions={readMenu.head}
        {...(edit && !blocked && !reply ? { edit } : {})}
        editor={event.failedCreate ? <FailedCreate port={port} event={event} /> : undefined}
        foot={
          (event.failedCreate || (reply && !event.replyUnconfirmed)) && !readActions.inlineRecovery
            ? null
            : renderCardFoot(edit, panel, blocked, readActions.inlineRecovery)
        }
        {...readCardDetails(event, { when, rows, maps, invited, canEdit: current !== null }, t)}
        tags={[...proposal.tags, ...eventTags(event, t), ...conflicts]}
        close={{ label: t("closeEvent"), onPress: () => commands.event(null) }}
      />
      {plan.device !== "phone" && toolbar && (
        <div className="cal-event-panel" data-call={call ? "" : undefined} onKeyDown={onKeyDown}>
          {toolbar}
        </div>
      )}
      {bridge}
      {menu}
      {removalQuestion}
      {readMenu.overlay}
    </>
  );
}

function useReadEventContent({
  event,
  events,
  today,
  actions,
  reply,
  pending,
  host,
  current,
  known,
  t,
}: Omit<OpenEventProps, "zones"> & {
  pending?: PendingInvitationDetails;
  host: HostContract;
  current: EditableEvent | null;
  known: readonly string[] | null;
  t: Text;
}) {
  const e = useText("event");
  const port = host.wires.calendar;
  const { removal, removalQuestion, ...readActions } = useReadCardActions(
    port,
    event,
    current,
    events !== undefined,
    reply,
  );
  const invited = !!pending || invitationOf(host, event, known);
  const call = useEventCall(event);
  const { letters, links } = useEventLetters(event);
  const rows = useEventCardRows(event, host, t, links);
  if (event.zoneUnknown) rows.unshift({ label: "", note: t("zoneUnknownEvent") });
  if (event.repliesUnsupported) rows.unshift({ label: "", note: e("fault.repliesUnsupported") });
  if (event.replyUnconfirmed) rows.unshift({ label: "", note: e("replyMayNotHaveReachedOrganizer") });
  else if (
    event.answerRefusal &&
    event.answerRefusal !== "answer_changed" &&
    !(event.repliesUnsupported && event.answerRefusal === "invitees_unsupported")
  ) {
    const reason =
      event.answerRefusal === "version_stale"
        ? "fault.answerStale"
        : calendarRefusalSentence(event.answerRefusal);
    rows.unshift({ label: "", note: e(reason) });
  } else if (event.editRefusal) {
    rows.unshift({ label: "", note: e(calendarRefusalSentence(event.editRefusal)) });
  }
  const proposal = proposalDetails(actions, event, letters, today, current !== null, t);
  if (proposal.row) rows.push(proposal.row);
  if (call) rows.push({ label: call.label, call });
  if (pending) rows.push(...pending.rows);
  const restriction = !current && !pending && eventTimeRestriction(event, invited, t);
  if (restriction) rows.push(restriction);
  const maps = useMaps(event.second ?? null);
  const { duplicate, hide, mail, retry } = readActions;
  const otherActions = !!(call || links.length || duplicate || hide || mail || retry);
  return { removal, removalQuestion, readActions, invited, call, rows, proposal, maps, otherActions };
}

function useStoredEdit(event: CalendarEventFace) {
  const { host } = useFrame();
  const port = host.wires.calendar;
  const known = useCalendarOwnAddresses();
  const allowed = useCallback(
    () =>
      port === NONE || event.viewOnly || event.failedCreate ? null : editableEvent(host, port, event, known),
    [port, event, host, known],
  );
  return { known, allowed, current: allowed() };
}

function renderEventAnswers(
  port: CalendarPort | typeof NONE,
  event: CalendarEventFace,
  t: Text,
  removal: PanelVerb | undefined,
  reply?: InvitationActions,
  propose?: AnswerSwitchProps["propose"],
) {
  if (removal && event.state === "off") {
    return (
      <AnswerSwitch
        label={t("actions.panel")}
        on="sheet"
        acts={[
          {
            id: removal.id,
            label: removal.label,
            primary: true,
            onPress: (e) => removal.onPress?.(e.currentTarget),
          },
        ]}
      />
    );
  }
  return port !== NONE && !event.viewOnly && reply ? (
    <EventAnswers key={event.id} reply={reply} event={event} propose={propose} />
  ) : null;
}

/** Someone else's invitation. An event on a shared CalDAV calendar the account writes is none. */
function invitationOf(host: HostContract, event: CalendarEventFace, own: readonly string[] | null) {
  const port = host.wires.calendar;
  if (port === NONE || event.state === "off") return false;
  const record = port.events().find(({ record }) => record.id === event.recordId)?.record;
  return (
    !!record?.organizer &&
    record.myAnswer !== null &&
    !onSharedCalDav(host, record) &&
    !eventOwned(record, own)
  );
}

function useEventEditor(
  event: CalendarEventFace,
  port: CalendarPort | typeof NONE,
  allowed: () => ReturnType<typeof editableEvent>,
  editNext: RefObject<string | null> | undefined,
) {
  const { host } = useFrame();
  const available = allowed() !== null;
  const storageKey = eventEditDraftKey(host.session.scope, event.id);
  const beforeRestore = useRef<(() => void) | null>(null);
  const revision = useRef(0);
  const [editing, setEditing] = useState<{
    port: CalendarPort;
    engine: typeof host.engine;
    record: CalendarEventRecord;
    exception: CalendarEventRecord | null;
    recovered?: EditRecovery;
    revision: number;
  } | null>(null);
  useEffect(() => {
    setEditing((was) => (was && available && was.port === port && was.engine === host.engine ? was : null));
  }, [available, port, host.engine]);
  useDraftRestore("edit", port, ({ snapshot }) => {
    const current = allowed();
    if (
      port !== NONE &&
      current &&
      snapshot.original.id === current.record.id &&
      snapshot.exception?.id === current.exception?.id &&
      snapshot.shown.id === event.recordId
    ) {
      beforeRestore.current?.();
      const confirmed = host.engine.store.get<CalendarEventRecord>("calendar_event", event.recordId);
      const saved = editIsAlreadySaved(snapshot, current, confirmed);
      setEditing({
        port,
        engine: host.engine,
        record: saved ? current.record : snapshot.original,
        exception: saved ? current.exception : snapshot.exception,
        recovered: saved ? undefined : snapshot,
        revision: ++revision.current,
      });
    }
  });
  const begin = useCallback(() => {
    const present = allowed();
    if (port === NONE || !present) return;
    const confirmed = host.engine.store.get<CalendarEventRecord>("calendar_event", event.recordId);
    const saved = readEventEditDraft(storageKey, present, confirmed);
    setEditing({
      port,
      engine: host.engine,
      record: saved?.original ?? present.record,
      exception: saved ? saved.exception : present.exception,
      recovered: saved ?? undefined,
      revision: ++revision.current,
    });
  }, [allowed, port, host.engine, storageKey, event.recordId]);
  useLayoutEffect(() => {
    if (editNext?.current !== event.id) return;
    editNext.current = null;
    begin();
  }, [editNext, event.id, begin]);
  return { editing, begin, end: () => setEditing(null), beforeRestore, storageKey };
}

function useReaderControls(
  event: CalendarEventFace,
  current: boolean,
  begin: ReturnType<typeof useEventEditor>["begin"],
) {
  const t = useText("calendar");
  const preview = useMailPatterns();
  const { route, plan } = useFrame();
  const back =
    preview && plan.device === "phone"
      ? route.place === "calsearch"
        ? t("search")
        : t("view." + route.place)
      : undefined;
  const eventText = useText("event");
  const edit = current
    ? { label: event.review ? eventText("review") : t("edit.action"), onPress: begin }
    : null;
  return { back, edit };
}
