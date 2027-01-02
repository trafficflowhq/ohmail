import { hasCalendarCapabilities } from "@ohmail/app-logic/calendar/offers";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  calendarInviteeLookup,
  isoOfDay,
  type CalendarConnectionRecord,
  type CalendarPort,
  type CalendarRecord,
  type PlainDate,
} from "@ohmail/app-logic/calendar";
import { isProtected } from "@ohmail/app-logic/reader";
import type { EngineMessage } from "@ohmail/wire";
import { newEventsCalendarOf, wayOfConnection } from "@ohmail/app-logic/calendar/setup";
import type { CalendarEventFields } from "@ohmail/wire";
import { QuickAdd } from "@ohmail/ui/calendar";
import { CalendarAccess, creationChoices } from "./CalendarAccess.js";
import { RefusalLine } from "@ohmail/ui/base";
import {
  useCalendarDraftSeed,
  useFrame,
  type CalendarDraftSeed,
  type CalendarGuest,
} from "../frame/commands.js";
import { useWindowHost } from "../frame/windows.js";
import { useOwnAddresses } from "../frame/room.js";
import { fragmentOf, routeOf } from "../frame/route.js";
import { useText, useTimeZone, type Text } from "../text/index.js";
import { useDiscardReport, type DraftWriteFailure } from "./draft-undo.js";
import { letterEventSeed } from "./use-new-event.js";
import { calendarOffers } from "./editable-event.js";
import { useCreateEvent } from "./use-create-event.js";
import { useNewDraft } from "./new-event-draft.js";
import { repeatOnDay, repeatRefusal } from "./repeat.js";
import { DraftTimeNotice } from "./DraftTimeNotice.js";
import { DraftFields } from "./DraftFields.js";
import { changedEntry, entryOf, inForm, type NewEventDraft } from "./draft-entry.js";
import {
  defaultAlarmsOf,
  draftCalendarIsReadOnly,
  draftTimes,
  draftDropTimes,
  fieldsOfDraft,
  previewOfDraft,
  type EventDraft,
} from "./event-draft.js";

import type { CalendarTones } from "./tones.js";
import type { CalendarEventFace } from "./faces.js";

export interface Props {
  readonly onPreview: (event: DraftPreview | null) => void;
  readonly port: CalendarPort;
  readonly now: { readonly day: PlainDate; readonly minutes: number };
  readonly calendars: readonly CalendarRecord[];
  readonly tones: CalendarTones;
  readonly connections: ReadonlyMap<string, CalendarConnectionRecord>;
  readonly preferred: string | null | undefined;
}

export type DraftPreview = {
  face: CalendarEventFace;
  moveRange: (times: Pick<CalendarEventFields, "start" | "end">) => void;
};

export function NewEvent(props: Props) {
  const current = useWindowHost()?.current;
  const { route } = useFrame();
  // The window keeps its letter ID, but only the launch form uses it.
  const detachedLetter = current?.kind === "cal" && route.words.from === "letter" ? current.id : undefined;
  const letter = route.words.letter ?? detachedLetter;
  return letter ? <EventFromLetter key={letter} {...props} id={letter} /> : <EventForm {...props} />;
}

function EventFromLetter({ id, ...props }: Props & { id: string }) {
  const { host } = useFrame();
  const own = useOwnAddresses();
  const letter = useSyncExternalStore(
    (cb) => host.engine.subscribe(cb),
    () =>
      host.engine.read().get<EngineMessage>("message", id) ??
      (host.engine.drainsCompleted() > 0 ? null : undefined),
    () => undefined,
  );
  if (letter === undefined) return null;
  const initial =
    letter && letter.sensitivity?.sensitive !== true && !isProtected(letter)
      ? letterEventSeed(letter, own)
      : undefined;
  return <EventForm {...props} initial={initial} sourceLetter={id} />;
}

function draftTarget(choices: Props["calendars"], chosen: string | null, preferred: Props["preferred"]) {
  return chosen === null
    ? (newEventsCalendarOf(preferred ?? null, choices) ?? undefined)
    : choices.find((c) => c.id === chosen);
}

function EventForm(props: Props & { initial?: CalendarDraftSeed; sourceLetter?: string }) {
  const { port, now, calendars, tones, connections, preferred, onPreview, initial } = props;
  const t = useText("calendar");
  const e = useText("event");
  const zone = useTimeZone();
  const choices = creationChoices(props);
  const draftState = useNewDraft(port, now, zone, choices, initial?.title, props.sourceLetter);
  const { seed, written, setDraft, chosen, choose, recovered, clear } = draftState;
  const [suggestions] = useState(() => seed.current?.guests ?? initial?.guests ?? []);
  const today = isoOfDay(now.day);
  const { draft, marks, guest } = useMemo(() => entryOf(written, today), [written, today]);
  const discardReport = useDiscardReport(port);
  const target = draftTarget(choices, chosen, preferred);
  const tone = target ? (tones.get(target.id) ?? "neutral") : null;
  const readOnly = draftCalendarIsReadOnly(calendars, connections, chosen ?? preferred, !choices.length);
  const card = useRef<HTMLDivElement>(null);
  const created = useCreateEvent(port, card, clear);
  const { eventId, create, close, request, committed, busy, failure, setFailure } = created;
  const input = useNewDraftPreview(
    { port, draft, target: busy ? undefined : target, zone, tone, eventId },
    request,
    onPreview,
    setDraft,
  );
  const selectCalendar = (id: string) => {
    choose(id);
    setFailure(null);
  };
  const change = (edit: Partial<NewEventDraft>) => {
    if (chosen === null && target) choose(target.id);
    setDraft(changedEntry(written, draft, edit));
    setFailure(null);
  };
  const connection = target && connections.get(target.connectionId);
  const iCloud = connection !== undefined && wayOfConnection(connection) === "icloud";
  const inviteesRefused = recovered?.calendar === target?.id && recovered?.inviteesRefused;
  const canInvite = !!target && calendarOffers(connection, target, "guests") && !inviteesRefused;
  const { invitees, invitation, proposedGuests, saveWithoutGuests } = useNewInvitees(
    draft.invitees,
    suggestions,
    canInvite ? guest : undefined,
    canInvite,
    iCloud,
    change,
  );
  const { formDraft, extraAlert, callNotSupported, ready, refused } = draftLimits(
    draft,
    target,
    connection,
    draft.zone ?? zone,
    t,
    e,
  );
  const add = () => {
    if (!ready || request.current) return;
    void create({ ...draft, invitees }, target, recovered?.writeId);
  };
  const refusal = failure ?? (recovered?.calendar === target?.id ? recovered?.reason : undefined) ?? refused;
  const guestNamed = !!guest || !!draft.invitees?.length || suggestions.length > 0;
  const noInvitations = guestNamed && connection?.provider === "caldav" && !canInvite && !inviteesRefused;
  const draftCalendar = chosen ?? target?.id ?? null;
  useNewDraftDeparture(written, draftCalendar, recovered, discardReport, busy, request, committed);
  return (
    <QuickAdd
      ref={card}
      busy={busy}
      label={t("create.title")}
      tone={tone}
      line={{
        label: t("create.title"),
        placeholder: t("create.example"),
        value: written.title,
        found: marks,
        onChange: (title) => change({ title, typed: true }),
        ref: input,
      }}
      close={{ label: t("closeEvent"), onPress: close }}
      onAdd={add}
    >
      <DraftTimeNotice issue={draftTimes(draft, draft.zone ?? zone).issue} />
      <DraftFields
        draft={{ ...formDraft, invitees }}
        repeatShapes={connection?.repeatShapes}
        edit={{
          canInvite,
          canAddAlert: target !== undefined,
          canAddSecondAlert:
            extraAlert || (calendarOffers(connection, target, "reminders_many") && !draft.allDay),
          showCall: calendarOffers(connection, target, "call_link") || callNotSupported,
          inviteesAbove: card,
          invitation,
          proposedGuests,
        }}
        today={today}
        calendar={target}
        tone={tone}
        chooser={{ choices, choose: selectCalendar }}
        timeZone={draft.zone ?? zone}
        change={change}
        cancel={{ label: t("edit.cancel"), onPress: close }}
        submit={{
          label: t(
            saveWithoutGuests ? "draft.saveWithoutGuests" : invitation ? "create.addAndInvite" : "create.add",
          ),
          keyHint: "↵",
          disabled: busy || !ready,
          onPress: add,
        }}
      />
      {noInvitations && <RefusalLine start>{t("edit.noInvitations")}</RefusalLine>}
      {!choices.length && <CalendarAccess calendars={calendars} connections={connections} />}
      {!!choices.length && (refusal || readOnly) && (
        <RefusalLine start alert={!!failure || !!recovered}>
          {refusal ?? e("refusal.readOnly")}
        </RefusalLine>
      )}
    </QuickAdd>
  );
}

function useNewInvitees(
  current: EventDraft["invitees"],
  suggestions: readonly CalendarGuest[],
  quickName: string | undefined,
  canInvite: boolean,
  iCloud: boolean,
  change: (edit: Partial<EventDraft>) => void,
) {
  const accepted = new Map((current ?? []).map((guest) => [guest.address.toLowerCase(), guest]));
  const guests = [...accepted.values()];
  const mail = useText("calmail");
  const quickGuest = useQuickGuest(quickName, guests);
  const proposals = new Map<string, CalendarGuest>();
  for (const person of suggestions) {
    const address = person.address.toLowerCase();
    if (!accepted.has(address) && !proposals.has(address)) proposals.set(address, person);
  }
  if (quickGuest && !proposals.has(quickGuest.address.toLowerCase())) {
    proposals.set(quickGuest.address.toLowerCase(), quickGuest);
  }
  const proposedGuests = [...proposals.values()].map((person) => {
    const name = person.name || person.address;
    return {
      name,
      label: person === quickGuest ? name : mail("inviteGuest", { name }),
      take: () =>
        change({
          invitees: [
            ...guests,
            { address: person.address, name: person.name || null, role: "required", answer: "none" },
          ],
        }),
    };
  });
  return {
    invitees: canInvite ? guests : [],
    invitation:
      canInvite && guests.length
        ? { guests: guests.map(({ name, address }) => name || address), iCloud }
        : undefined,
    proposedGuests,
    saveWithoutGuests: !canInvite && guests.length > 0,
  };
}

function useQuickGuest(name: string | undefined, guests: readonly CalendarGuest[]) {
  const { host } = useFrame();
  const own = useOwnAddresses();
  const leftOut = JSON.stringify(
    [...own, ...guests.map(({ address }) => address)].map((address) => address.toLowerCase()),
  );
  const reader = host.engine.read();
  const key = `${reader.stampOf("message")}:${reader.stampOf("draft")}:${Math.floor(Date.now() / 60_000)}`;
  const named = !!name;
  const lookup = useMemo(() => {
    void key;
    return named ? calendarInviteeLookup(host.engine.read(), JSON.parse(leftOut)) : undefined;
  }, [host.engine, key, leftOut, named]);
  return name && lookup ? lookup(name, "quick")[0] : undefined;
}

function useNewDraftPreview(
  {
    port,
    draft,
    target,
    zone,
    tone,
    eventId,
  }: {
    port: CalendarPort;
    draft: NewEventDraft;
    target: CalendarRecord | undefined;
    zone: string;
    tone: CalendarEventFace["tone"];
    eventId: string;
  },
  request: RefObject<symbol | null>,
  onPreview: Props["onPreview"],
  setDraft: Dispatch<SetStateAction<NewEventDraft>>,
) {
  const { host } = useFrame();
  const seed = useCalendarDraftSeed();
  const untitled = useText("calendar")("create.title");
  useLayoutEffect(() => {
    const face = target && previewOfDraft(draft, target, draft.zone ?? zone, untitled, tone, eventId);
    onPreview(
      face
        ? {
            face,
            moveRange: (times) => {
              if (request.current) return;
              const next = draftDropTimes(times, draft.zone ?? zone);
              setDraft({ ...inForm(draft), ...next });
            },
          }
        : null,
    );
    return () => onPreview(null);
  }, [draft, target, zone, untitled, tone, onPreview, request, setDraft, eventId]);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    seed.current = null;
    input.current?.focus();
    return () => {
      request.current = null;
    };
  }, [host.engine, port, seed, request]);
  return input;
}

/** What this calendar cannot keep of the draft (a repeat, a second alert, a call), and whether it can be added. */
function draftLimits(
  draft: NewEventDraft,
  target: CalendarRecord | undefined,
  connection: CalendarConnectionRecord | undefined,
  zone: string,
  t: Text,
  e: Text,
) {
  const start = draftTimes(draft, zone).times?.start;
  const badRule = repeatRefusal(draft.repeat, start, connection?.repeatShapes, t);
  const formDraft =
    target && draft.alarms === undefined
      ? { ...draft, alarms: defaultAlarmsOf(target, draft.allDay) }
      : draft;
  const extraAlert = (formDraft.alarms?.length ?? 0) > 1;
  const tooManyAlerts =
    !calendarOffers(connection, target, "reminders_many") &&
    ((hasCalendarCapabilities(connection) ? formDraft : draft).alarms?.length ?? 0) > 1;
  const callNotSupported = !!draft.callLink?.trim() && !calendarOffers(connection, target, "call_link");
  const ready =
    !!target && !badRule && !tooManyAlerts && !callNotSupported && !!fieldsOfDraft(draft, target, zone);
  const refused = badRule ?? (tooManyAlerts || callNotSupported ? e("fault.notAllowed") : null);
  return { formDraft, extraAlert, callNotSupported, ready, refused };
}

function useNewDraftDeparture(
  draft: EventDraft,
  calendar: string | null,
  failure: DraftWriteFailure | undefined,
  report: ReturnType<typeof useDiscardReport>,
  busy: boolean,
  request: RefObject<symbol | null>,
  committed: RefObject<boolean>,
) {
  const { host, route } = useFrame();
  const address = host.device.address;
  const at = fragmentOf(route);
  const hasWords = Boolean(
    draft.title.trim() ||
    draft.place?.trim() ||
    draft.notes?.trim() ||
    draft.repeat ||
    draft.invitees?.length ||
    draft.alarms !== undefined,
  );
  const departure = useRef(() => {});
  departure.current = () => {
    if (hasWords && !committed.current) report({ kind: "new", draft, calendar, failure });
  };
  useLayoutEffect(() => {
    if (!hasWords && !busy) return;
    return address.holdLeave(
      (resume) => {
        if (request.current && !committed.current) return;
        departure.current();
        resume();
      },
      at,
      (next) => routeOf(next).words.panel !== "new",
    );
  }, [address, at, busy, committed, hasWords, request]);
}
