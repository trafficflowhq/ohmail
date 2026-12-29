import type { KeyboardEvent, RefObject } from "react";
import {
  readerZones,
  type CalendarConnectionRecord,
  type CalendarEventRecord,
  type CalendarPort,
  type CalendarRecord,
} from "@ohmail/app-logic/calendar";
import { wayOfConnection } from "@ohmail/app-logic/calendar/setup";
import { Button, RefusalLine } from "@ohmail/ui/base";
import type { PanelVerb } from "@ohmail/ui/mail";
import { EditorActionBar } from "./EditorActionBar.js";
import { EventCard } from "@ohmail/ui/calendar";
import { useFrame } from "../frame/commands.js";
import type { CardPlacement } from "./use-event-placement.js";
import { useEditLeave } from "./use-edit-leave.js";
import { useLocale, useText, useTimeZone } from "../text/index.js";
import { DraftFields } from "./DraftFields.js";
import { useOpenNewDraft } from "./draft-undo.js";
import { draftForDuplicate, draftTimeChanged, sentInvitees } from "./edit-draft.js";
import { draftTimes, type EventDraft } from "./event-draft.js";
import { DraftTimeNotice } from "./DraftTimeNotice.js";
import { draftWhen, eventWhen } from "./event-words.js";
import { EditQuestions } from "./EditQuestions.js";
import { calendarOffers, type EditableEvent } from "./editable-event.js";
import { useMoveChooser, type CalendarChooser, type EventCalendarMove } from "./DraftCalendarMenu.js";
import type { CalendarEventFace } from "./faces.js";
import { useEditDraft, type EditRecovery } from "./kept-event-edit.js";
import { calendarCommandBlocked } from "./event-card-keys.js";

interface Props {
  readonly port: CalendarPort;
  readonly actionItems: readonly PanelVerb[];
  readonly move: EventCalendarMove;
  readonly connection: CalendarConnectionRecord | undefined;
  readonly scopeAnchor?: HTMLElement;
  readonly original: CalendarEventRecord;
  readonly exception: CalendarEventRecord | null;
  readonly allowed: () => EditableEvent | null;
  readonly calendar: CalendarRecord;
  readonly face: CalendarEventFace;
  readonly when: string;
  readonly today: string;
  readonly recovered?: EditRecovery;
  readonly storageKey: string;
  readonly card: RefObject<HTMLDivElement | null>;
  readonly placement?: CardPlacement;
  readonly beforeRestore: RefObject<(() => void) | null>;
  readonly finish: () => void;
}

function editOptions(
  { connection, calendar, original }: Props,
  { initial, patch, draft }: ReturnType<typeof useEditDraft>,
) {
  const timeEditable =
    initial.timeEditable &&
    (original.start.kind !== "floating" || calendarOffers(connection, calendar, "floating_time"));
  // The scope question offers one day only for an unchanged, applicable rule.
  const scopeDraft =
    patch?.private !== undefined &&
    !calendarOffers(connection, calendar, "private_on_occurrence") &&
    draft.repeat
      ? { ...draft, repeat: undefined }
      : draft;
  return { timeEditable, scopeDraft };
}

export function EditEvent(props: Props) {
  const {
    port,
    actionItems,
    move,
    connection,
    original,
    exception,
    allowed,
    calendar,
    face,
    when,
    today,
    card,
    placement,
    scopeAnchor,
  } = props;
  const ordinaryOnly = allowed()?.sharedCopy === true;
  const { commands, plan } = useFrame();
  const t = useText("calendar");
  const zone = useTimeZone();
  const edit = useEditDraft({
    original,
    exception,
    calendar,
    canWriteCall: calendarOffers(connection, calendar, "call_link"),
    recovered: props.recovered,
    storageKey: props.storageKey,
    face,
    zone,
    port,
    beforeRestore: props.beforeRestore,
    finish: props.finish,
  });
  const { snapshot, initial, draft, setDraft, dirty, patch } = edit;
  const duplicate = useOpenNewDraft(port);
  const saving = useEditLeave(port, snapshot, allowed, patch, face.ref.occurrence, edit);
  const { chooser, saveMove } = useMoveChooser(move, calendar, dirty, t);
  const { invitation, blocked, ready, save, cancelEdit } = editFooter(
    saving,
    saveMove,
    move.blocked,
    patch !== null && Object.keys(patch).length > 0,
  );
  const change = (edit: Partial<EventDraft>) => {
    setDraft((previous) => ({ ...previous, ...edit }));
    saving.clear();
  };
  const sourceZone = original.start.kind === "instant" ? "UTC" : original.start.zone;
  const draftZone = draft.zone ?? sourceZone ?? zone;
  const { timeEditable, scopeDraft } = editOptions(props, edit);
  const phone = plan.device === "phone";
  const panel = (
    <EditorActionBar
      items={actionItems}
      close={phone ? undefined : () => commands.event(null)}
      duplicate={() => duplicate(draftForDuplicate(snapshot.shown, face, zone), calendar.id)}
      blocked={blocked}
      ordinaryOnly={ordinaryOnly}
      timeZone={timeEditable && !original.repeat && !draft.allDay ? draftZone : undefined}
      draft={draft}
      change={change}
    />
  );
  return (
    <>
      <EventCard
        ref={card}
        {...placement}
        title={t("edit.event")}
        tone={face.tone}
        frame={phone ? "sheet" : "card"}
        foot={phone ? panel : undefined}
        titleInput={{
          label: t("create.name"),
          value: draft.title,
          onChange: (title) => change({ title }),
          readOnly: blocked,
        }}
        close={{ label: t("closeEvent"), onPress: () => commands.event(null) }}
        onKeyDown={(event) => editorKeys(event, ready, cancelEdit, save)}
        editor={
          <EditorContents
            {...{
              chooser,
              draft,
              today,
              calendar,
              tone: face.tone,
              original,
              shown: snapshot.shown,
              connection,
              change,
              cancelEdit,
              ready,
              when,
              blocked,
              saving,
              invitation,
              save,
              ordinaryOnly,
            }}
            zone={draftZone}
            timeEditable={timeEditable}
            issue={
              draftTimeChanged(draft, initial.draft) ? draftTimes(draft, draft.zone ?? zone).issue : null
            }
          />
        }
      />
      {!phone && <div className="cal-event-panel cal-edit-panel">{panel}</div>}
      <EditQuestions
        anchor={card}
        {...saving}
        {...{ scopeAnchor, draft: scopeDraft, original, exception, connection, port, face }}
        moves={patch?.start !== undefined}
      />
    </>
  );
}

function editFooter(
  saving: ReturnType<typeof useEditLeave>,
  saveMove: (() => void) | null | undefined,
  moveBlocked: boolean,
  hasPatch: boolean,
) {
  const { busy, conflict, leave, question, scopeAsked, submit } = saving;
  const inlineQuestion = !!question?.invited.length;
  const blocked = busy || scopeAsked || (question !== null && !inlineQuestion) || moveBlocked;
  return {
    invitation: inlineQuestion ? question : saveMove ? null : saving.invitation,
    blocked,
    ready: !blocked && (inlineQuestion || (!conflict && (!!saveMove || hasPatch))),
    save: inlineQuestion ? saving.confirm : (saveMove ?? submit),
    cancelEdit: () => {
      if (blocked) return;
      if (inlineQuestion) saving.cancel();
      else leave();
    },
  };
}

function invitationRow(
  invitation: ReturnType<typeof useEditLeave>["invitation"],
  connection: CalendarConnectionRecord | undefined,
) {
  return invitation
    ? {
        guests: invitation.invited,
        updated: invitation.names.slice(0, invitation.names.length - invitation.invited.length),
        iCloud: connection !== undefined && wayOfConnection(connection) === "icloud",
      }
    : undefined;
}

function EditorContents({
  draft,
  chooser,
  today,
  calendar,
  tone,
  original,
  connection,
  change,
  cancelEdit,
  ready,
  when,
  blocked,
  saving,
  invitation,
  save,
  shown,
  ordinaryOnly,
  zone,
  timeEditable,
  issue,
}: Pick<Props, "today" | "calendar" | "original" | "connection" | "when"> & {
  draft: EventDraft;
  chooser: CalendarChooser;
  tone: CalendarEventFace["tone"];
  change: (edit: Partial<EventDraft>) => void;
  cancelEdit: () => void;
  ready: boolean;
  blocked: boolean;
  saving: ReturnType<typeof useEditLeave>;
  invitation: ReturnType<typeof useEditLeave>["invitation"];
  save: () => void;
  shown: CalendarEventRecord;
  ordinaryOnly: boolean;
  zone: string;
  timeEditable: boolean;
  issue: ReturnType<typeof draftTimes>["issue"];
}) {
  const t = useText("calendar");
  const provider = connection?.provider;
  const { failure, conflict, busy, mine, discard } = saving;
  const { host } = useFrame();
  const current = saving.displayed;
  const latest = current?.exception ?? current?.record;
  return (
    <>
      <div className="cal-edit-fields" inert={blocked}>
        <DraftTimeNotice issue={issue} />
        {!ordinaryOnly &&
          shown.invitees.length > 0 &&
          provider === "caldav" &&
          !calendarOffers(connection, calendar, "guests") && (
            <RefusalLine start>{t("edit.noInvitations")}</RefusalLine>
          )}
        <DraftFields
          {...{ draft, today, calendar, tone, change, chooser }}
          ordinaryOnly={ordinaryOnly}
          repeatFixed={!!original.repeat?.added.length || original.status === "cancelled"}
          repeatShapes={connection?.repeatShapes}
          placeSource={original.id}
          cancel={{ label: t("edit.cancel"), onPress: cancelEdit }}
          submit={{
            label: invitation
              ? t("edit.sendInvitation", { count: invitation.invited.length })
              : t("edit.save"),
            keyHint: "↵",
            disabled: !ready,
            onPress: save,
          }}
          fixedTime={timeEditable ? undefined : when}
          timeZone={zone}
          edit={{
            invitation: invitationRow(invitation, connection),
            sentGuests: sentInvitees(host.engine.store.get<CalendarEventRecord>("calendar_event", shown.id)),
            canInvite:
              !ordinaryOnly &&
              calendarOffers(connection, calendar, original.repeat ? "guests_on_series" : "guests") &&
              original.invitees.every(
                ({ address, role, resource }) =>
                  address.toLowerCase() === original.organizer?.address.toLowerCase() ||
                  ["optional", "required"].includes(role) ||
                  resource === true,
              ),
            canAddAlert:
              (!ordinaryOnly || !!original.repeat) &&
              original.alarms.every(({ method }) => method === "notice"),
            canAddSecondAlert:
              !ordinaryOnly && calendarOffers(connection, calendar, "reminders_many") && !draft.allDay,
            showCall: !ordinaryOnly && calendarOffers(connection, calendar, "call_link"),
          }}
        />
      </div>
      {failure && (
        <div className="cal-edit-failure">
          <RefusalLine start>{failure}</RefusalLine>
          {latest && <ConflictCopies {...{ draft, latest, zone, when }} />}
          {conflict && !saving.question?.invited.length && (
            <Button kind="two" size="s" onPress={mine} disabled={busy}>
              {t("edit.keepMine")}
            </Button>
          )}
          <Button kind="quiet" size="s" onPress={discard} disabled={busy}>
            {t(conflict ? "edit.keepTheirs" : "edit.discard")}
          </Button>
        </div>
      )}
    </>
  );
}

function ConflictCopies({
  draft,
  latest,
  zone,
  when,
}: {
  draft: EventDraft;
  latest: CalendarEventRecord;
  zone: string;
  when: string;
}) {
  const t = useText("calendar");
  const locale = useLocale();
  return (
    <dl className="cal-edit-conflict">
      <dt>{t("edit.mine")}</dt>
      <dd className="cal-edit-conflict-copy">
        {draft.title} · {draftWhen(draft, locale)}
        {draft.place !== latest.place && draft.place && ` · ${draft.place}`}
        {draft.notes !== latest.notes && draft.notes && ` · ${draft.notes}`}
      </dd>
      <dt>{t("edit.theirs")}</dt>
      <dd className="cal-edit-conflict-copy">
        {latest.title} · {eventWhen(latest, zone, readerZones(), locale, "dated") ?? when}
        {draft.place !== latest.place && latest.place && ` · ${latest.place}`}
        {draft.notes !== latest.notes && latest.notes && ` · ${latest.notes}`}
      </dd>
    </dl>
  );
}

function editorKeys(
  event: KeyboardEvent<HTMLDivElement>,
  ready: boolean,
  cancelEdit: () => void,
  submit: () => void,
) {
  if (event.defaultPrevented || calendarCommandBlocked(event.repeat, event.nativeEvent)) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    cancelEdit();
  }
  if (
    ready &&
    event.key === "Enter" &&
    event.target instanceof HTMLInputElement &&
    !event.altKey &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey
  ) {
    event.preventDefault();
    event.stopPropagation();
    submit();
  }
}
