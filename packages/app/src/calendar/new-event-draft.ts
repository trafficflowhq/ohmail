import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { durableRemove, durableSet, localStorageDoor } from "@ohmail/app-logic/storage/durable";
import { calendarEventDraftKey, legacyLetterEventDraftKey } from "@ohmail/app-logic/storage/persisted-ui";
import { scopeSuffix, type StorageScope } from "@ohmail/app-logic/storage/scope";
import { dayOfIso, isoOfDay, nowIn, readerZones, type CalendarPort } from "@ohmail/app-logic/calendar";
import { useCalendarDraftSeed, useFrame } from "../frame/commands.js";
import { useDraftRestore, type DraftWriteFailure } from "./draft-undo.js";
import { clockAt, startDraft } from "./event-draft.js";
import type { NewEventDraft } from "./DraftFields.js";
import type { Props } from "./NewEvent.js";

const storage = localStorageDoor("calendar.new-event-draft");

export function newEventDraftKey(scope: StorageScope, sourceLetter?: string): string {
  return calendarEventDraftKey(scopeSuffix(scope), sourceLetter);
}

function readStoredDraft(key: string, legacy: string | undefined): string | null {
  const current = storage.get(key);
  if (legacy === undefined) return current;
  const previous = storage.get(legacy);
  if (previous === null) return current;
  if (current !== null || durableSet(key, previous, "calendar.draft") === "stored") {
    durableRemove(legacy, "calendar.draft");
  }
  return current ?? previous;
}

export function useNewDraft(
  port: CalendarPort,
  now: Props["now"],
  zone: string,
  choices: Props["calendars"],
  initialTitle?: string,
  sourceLetter?: string,
) {
  const { route, host } = useFrame();
  const seed = useCalendarDraftSeed();
  const owner = scopeSuffix(host.session.scope);
  const storageKey = calendarEventDraftKey(owner, sourceLetter);
  const legacyKey = sourceLetter === undefined ? undefined : legacyLetterEventDraftKey(owner, sourceLetter);
  const initialChoices = useRef(choices);
  const hydrated = useRef(false);
  const [written, setDraft] = useState<NewEventDraft>(() => {
    const clock = nowIn(Date.now(), zone, readerZones()) ?? now;
    const day = dayOfIso(route.words.draftDay ?? route.sub) ?? clock.day;
    const event = seed.current?.event;
    const arrival =
      event?.endInstant !== undefined && event.zone ? clockAt(event.endInstant, event.zone) : null;
    return {
      ...startDraft(isoOfDay(day), clock.minutes, route.words.slot),
      title: seed.current?.title ?? initialTitle ?? "",
      ...(event && {
        day: event.day,
        endDay: arrival?.day ?? event.endDay,
        from: event.from,
        to: arrival?.to ?? event.to,
        laterEnd: arrival?.laterEnd,
        allDay: event.allDay,
        zone: event.zone,
        place: event.place,
        notes: event.notes,
        repeat: event.repeat,
        invitees: seed.current?.guests.map(({ address, name }) => ({
          address,
          name,
          role: "required" as const,
          answer: "none" as const,
        })),
      }),
    };
  });
  const [chosen, choose] = useState<string | null>(null);
  const [recovered, recover] = useState<DraftWriteFailure | undefined>();
  useLayoutEffect(() => {
    if (seed.current?.event) {
      hydrated.current = true;
      return;
    }
    try {
      const raw = readStoredDraft(storageKey, legacyKey);
      if (raw) {
        const saved = JSON.parse(raw) as { draft?: NewEventDraft; calendar?: string | null };
        if (saved.draft?.day && saved.draft.from && saved.draft.to) {
          setDraft(saved.draft);
          choose(initialChoices.current.find((c) => c.id === saved.calendar)?.id ?? null);
        }
      }
    } catch {
      // A blocked or malformed local draft does not prevent opening a new event.
    }
    hydrated.current = true;
  }, [seed, storageKey, legacyKey]);
  useEffect(() => {
    if (!hydrated.current) return;
    durableSet(storageKey, JSON.stringify({ draft: written, calendar: chosen }), "calendar.draft");
  }, [chosen, storageKey, written]);
  useDraftRestore("new", port, ({ draft, calendar, failure }) => {
    setDraft(draft);
    choose(calendar);
    recover(failure);
  });
  const clear = () => clearNewEventDraft(host.session.scope, sourceLetter);
  return { seed, written, setDraft, chosen, choose, recovered, clear };
}

export function clearNewEventDraft(scope: StorageScope, sourceLetter?: string): void {
  const owner = scopeSuffix(scope);
  if (sourceLetter !== undefined)
    durableRemove(legacyLetterEventDraftKey(owner, sourceLetter), "calendar.draft");
  durableRemove(calendarEventDraftKey(owner, sourceLetter), "calendar.draft");
}
