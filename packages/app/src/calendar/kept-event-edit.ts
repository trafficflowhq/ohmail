import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { CalendarEventRecord, CalendarPort, CalendarRecord } from "@ohmail/app-logic/calendar";
import { localStorageDoor } from "@ohmail/app-logic/storage/durable";
import { calendarEditDraftPrefix } from "@ohmail/app-logic/storage/persisted-ui";
import type { StorageScope } from "@ohmail/app-logic/storage/scope";
import { useDiscardReport } from "./draft-undo.js";
import {
  draftDiffers,
  draftOfRecord,
  editAlreadyApplied,
  editCopy,
  eventChanges,
  patchOnScope,
} from "./edit-draft.js";
import type { CalendarEventFace } from "./faces.js";
import type { EditableEvent } from "./editable-event.js";
import type { EventDraft } from "./event-draft.js";

const storage = localStorageDoor("calendar.draft");

export interface EventEditSnapshot {
  readonly baseZone: string;
  readonly original: CalendarEventRecord;
  readonly exception: CalendarEventRecord | null;
  readonly shown: CalendarEventRecord;
  readonly draft: EventDraft;
}

export type EditRecovery = EventEditSnapshot & { readonly raw?: string };

export function eventEditDraftKey(scope: StorageScope, event: string): string {
  return calendarEditDraftPrefix(scope) + encodeURIComponent(event);
}

export function editIsAlreadySaved(
  edit: EventEditSnapshot,
  current: EditableEvent,
  confirmed: CalendarEventRecord | undefined,
): boolean {
  if (!confirmed) return false;
  const { shown, draft, baseZone, original } = edit;
  const change = eventChanges(
    shown,
    draft,
    current.calendar,
    baseZone,
    current.connection?.provider === "caldav",
  );
  const applied =
    change && (current.exception ? change : patchOnScope(change, { kind: "record" }, original, shown));
  return applied !== null && Object.keys(applied).length > 0 && editAlreadyApplied(applied, confirmed);
}

export function readEventEditDraft(
  key: string,
  current: EditableEvent,
  confirmed: CalendarEventRecord | undefined,
) {
  const raw = storage.get(key);
  if (raw === null) return null;
  try {
    const saved = JSON.parse(raw) as Partial<EventEditSnapshot> | null;
    if (
      saved?.original?.id !== current.record.id ||
      saved.original.calendarId !== current.record.calendarId ||
      typeof saved.baseZone !== "string" ||
      saved.exception?.id !== current.exception?.id ||
      saved.shown?.id !== (current.exception ?? current.record).id ||
      !saved.shown.start ||
      !Array.isArray(saved.shown.invitees) ||
      !Array.isArray(saved.shown.alarms) ||
      typeof saved.draft?.title !== "string" ||
      !saved.draft.day ||
      !saved.draft.from ||
      !saved.draft.to
    )
      return null;
    const restored = {
      baseZone: saved.baseZone,
      original: saved.original,
      exception: saved.exception ?? null,
      shown: saved.shown,
      draft: saved.draft,
      raw,
    };
    if (!editIsAlreadySaved(restored, current, confirmed)) return restored;
    if (storage.get(key) === raw) storage.remove(key);
    return null;
  } catch {
    return null;
  }
}

function useKeptEventEdit(
  key: string,
  edit: EventEditSnapshot,
  dirty: boolean,
  restored: string | undefined,
) {
  const held = useRef(restored);
  const clear = () => {
    if (held.current !== undefined && storage.get(key) === held.current) storage.remove(key);
    held.current = undefined;
  };
  useLayoutEffect(() => {
    if (!dirty) {
      clear();
      return;
    }
    const words = JSON.stringify(edit);
    if (words !== held.current && storage.set(key, words) === "stored") held.current = words;
  });
  return clear;
}

export function useEditDraft({
  original,
  exception,
  calendar,
  canWriteCall,
  recovered,
  storageKey,
  face,
  zone,
  port,
  beforeRestore,
  finish,
}: {
  original: CalendarEventRecord;
  exception: CalendarEventRecord | null;
  calendar: CalendarRecord;
  canWriteCall: boolean;
  recovered?: EditRecovery;
  storageKey: string;
  face: CalendarEventFace;
  zone: string;
  port: CalendarPort;
  beforeRestore: RefObject<(() => void) | null>;
  finish: () => void;
}) {
  const [shown] = useState(
    () => recovered?.shown ?? { ...editCopy(exception ?? original, face), repeat: original.repeat },
  );
  const [editZone] = useState(recovered?.baseZone ?? zone);
  const [initial] = useState(() => draftOfRecord(shown, editZone));
  const [draft, setDraft] = useState(recovered?.draft ?? initial.draft);
  const dirty = draftDiffers(draft, initial.draft);
  const snapshot = { baseZone: editZone, draft, original, exception, shown };
  const clear = useKeptEventEdit(storageKey, snapshot, dirty, recovered?.raw);
  const discardReport = useDiscardReport(port);
  const report = () => {
    clear();
    discardReport({ kind: "edit", snapshot });
  };
  const changed = draftDiffers(draft, recovered?.draft ?? initial.draft);
  useLayoutEffect(() => {
    beforeRestore.current = changed ? report : null;
    return () => {
      beforeRestore.current = null;
    };
  });
  return {
    snapshot,
    initial,
    draft,
    setDraft,
    dirty,
    patch: eventChanges(shown, draft, calendar, editZone, canWriteCall),
    onLeave: dirty ? report : () => undefined,
    recovered: recovered !== undefined,
    finish: () => {
      clear();
      finish();
    },
  };
}
