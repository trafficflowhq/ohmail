/**
 * A PERSON'S CALENDAR ACTS OVER THE RECORDS THE FEED HOLDS: one pure overlay, used alike for the acts
 * still on this device and for the writes an event's record says the provider has not taken yet, and
 * the one selector a view reads, which says of each event whether it waits and where.
 *
 * Two waits, never blurred: `device` (the act is in this device's queue and has not reached our
 * server) and `provider` (our server holds it and the provider has not taken it). An unconfirmed
 * reply keeps the chosen answer. Other refusals show the provider's copy with the refusal beside it.
 *
 * Behind an entry of its own: the phone's engine, which keeps no calendar, never reaches it.
 */
import type {
  CalendarAct, CalendarEventAct, CalendarRemoveScope, CalendarEventFields, CalendarEventRecord, CalendarWriteMark, CalendarTime, CalendarWriteFault, ISODateTime,
} from "@ohmail/wire";
import type { CalendarSettlement, CalendarRefusalWord } from "./calendar-receipts.js";
import { composeZonedWallClock } from "./zone.js";

/** The instant a record this device made stands at until our server has it. */
const NOT_YET: ISODateTime = new Date(0).toISOString();

/**
 * A time's moment as a record keeps it, for a view's place of an event the server has not ranged
 * yet: a day and a clock with no zone read as UTC, a clock in a zone resolved by the platform.
 */
function momentIso(t: CalendarTime): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/.exec(t.value);
  if (m === null) return null;
  const asUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0));
  let ms = asUtc;
  if (t.kind === "zoned" && t.zone !== undefined) {
    try {
      ms = composeZonedWallClock({ year: Number(m[1]), month: Number(m[2]), day: Number(m[3]), hour: Number(m[4] ?? 0), minute: Number(m[5] ?? 0), second: Number(m[6] ?? 0) }, t.zone).instant.getTime();
    } catch {
      // An unknown zone or an impossible reading: read as UTC, as every reader of a record's range does.
      ms = asUtc;
    }
  }
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** A record's fields set from an act's: each field present is written, the times with the moments they make. */
export function withCalendarFields(r: CalendarEventRecord, f: Partial<CalendarEventFields>): CalendarEventRecord {
  const next: CalendarEventRecord = { ...r };
  if (f.title !== undefined) next.title = f.title;
  if (f.notes !== undefined) next.notes = f.notes;
  if (f.place !== undefined) next.place = f.place;
  if (f.callLink !== undefined) next.callLink = f.callLink;
  if (f.busy !== undefined) next.busy = f.busy;
  if (f.private !== undefined) next.private = f.private;
  if (f.start !== undefined && f.end !== undefined) {
    next.start = f.start;
    next.end = f.end;
    next.duration = null;
    next.startsAt = momentIso(f.start) ?? r.startsAt;
    next.endsAt = f.repeat === undefined ? (r.repeat === null ? momentIso(f.end) : r.endsAt) : r.endsAt;
  }
  if (f.repeat !== undefined) {
    next.repeat = f.repeat === null ? null : { rules: [f.repeat], excluded: r.repeat?.excluded ?? [], added: r.repeat?.added ?? [] };
    // A series' last moment is the provider's to say; until then it may run on.
    next.endsAt = f.repeat === null ? momentIso(next.end ?? next.start) : null;
  }
  if (f.invitees !== undefined) {
    const confirmed = new Map(r.invitees.map(({ address, answer }) => [address.toLowerCase(), answer]));
    next.invitees = f.invitees.map((p) => ({ ...p, answer: confirmed.get(p.address.toLowerCase()) ?? "none" }));
  }
  if (f.alarms !== undefined) next.alarms = f.alarms.map((minutesBefore) => ({ minutesBefore, method: "notice" as const }));
  return next;
}

/** A new event as the person made it, before any server has it. */
export function newEventOf(act: Extract<CalendarEventAct, { kind: "calendar_event_create" }>): CalendarEventRecord {
  const blank: CalendarEventRecord = {
    id: act.eventId, calendarId: act.calendarId, uid: "", recurrenceId: "", thisAndFuture: false, sequence: 0, status: "confirmed",
    title: "", notes: null, place: null, callLink: null, start: act.event.start, end: act.event.end, duration: null,
    startsAt: NOT_YET, endsAt: null, occurrenceAt: null, repeat: null, busy: true, private: false, organizer: null,
    myAnswer: null, heldBack: false, invitees: [], alarms: [], cut: false, writes: [], updatedAt: NOT_YET,
  };
  return withCalendarFields(blank, act.event);
}

function sameAttendeeCopy(record: CalendarEventRecord, act: Extract<CalendarEventAct, {
  kind: "calendar_event_delete" | "calendar_event_answer";
}>): boolean {
  return act.copy?.calendarId === record.calendarId && act.copy.attendee === record.hideAttendee;
}

/**
 * THE ONE OVERLAY: `acts` laid over `records` in order. A new event appears; a change is written onto
 * the record whole; a removal takes it out; a move gives it its new calendar; an answer is the
 * account's own. An existing changed occurrence can take its own edit while it waits.
 */
export function applyCalendarActs(records: readonly CalendarEventRecord[], acts: readonly CalendarEventAct[]): CalendarEventRecord[] {
  const byId = new Map(records.map((r) => [r.id, r] as const));
  // Two calendars may each hold a series of one uid, so a day belongs to the series it stood beside at first.
  const stoodIn = new Map(records.map((r) => [r.id, r.calendarId] as const));
  const daysOf = (series: CalendarEventRecord): CalendarEventRecord[] =>
    !series.repeat || !series.uid || series.recurrenceId !== "" ? [] : [...byId.values()].filter((day) => day.id !== series.id &&
      day.uid === series.uid && day.calendarId === series.calendarId && stoodIn.get(day.id) === stoodIn.get(series.id));
  for (const act of acts) {
    if (act.kind === "calendar_event_create") {
      if (!byId.has(act.eventId)) byId.set(act.eventId, newEventOf(act));
      continue;
    }
    const r = byId.get(act.eventId);
    if (!r) continue;
    if (act.kind === "calendar_event_delete" && act.hide) {
      if (!sameAttendeeCopy(r, act) || r.thisAndFuture || r.heldBack || r.status === "cancelled" || r.myAnswer === "declined") continue;
      const [base, seriesBase] = act.base.split("/");
      const at = act.scope.kind === "record" ? "" : act.scope.at;
      if (base !== r.updatedAt) continue;
      let target = r;
      if (r.recurrenceId) {
        if (act.scope.kind !== "occurrence" || act.scope.at !== r.recurrenceId || !seriesBase) continue;
        const series = [...byId.values()].find((candidate) =>
            candidate.calendarId === r.calendarId && candidate.uid === r.uid && !candidate.recurrenceId &&
            candidate.repeat && candidate.updatedAt === seriesBase && candidate.hideAttendee === r.hideAttendee &&
            candidate.organizer?.address === r.organizer?.address);
        if (!series) continue;
        target = series;
      } else if (seriesBase || act.scope.kind === "following" ||
        act.scope.kind === "occurrence" && records.some((candidate) =>
          candidate.calendarId === r.calendarId && candidate.uid === r.uid && candidate.recurrenceId === at)) continue;
      const prior = target.hiddenOccurrences ?? [];
      if (!prior.includes("") && !prior.includes(at)) {
        byId.set(target.id, { ...target, hiddenOccurrences: at ? [...prior, at] : [""] });
      }
      continue;
    }
    if (act.kind === "calendar_event_answer" && act.copy && !sameAttendeeCopy(r, act)) continue;
    if (act.kind === "calendar_event_update" && r.recurrenceId !== "") {
      if (act.scope.kind === "occurrence" && act.scope.at === r.recurrenceId)
        byId.set(r.id, withCalendarFields(r, act.change));
      continue;
    }
    if ("scope" in act && act.scope.kind !== "record") {
      if (act.kind === "calendar_event_answer" && act.scope.at === r.recurrenceId)
        byId.set(r.id, { ...r, myAnswer: act.answer });
      continue;
    }
    switch (act.kind) {
      case "calendar_event_update": byId.set(r.id, withCalendarFields(r, act.change)); break;
      case "calendar_event_delete":
        for (const day of [r, ...daysOf(r)]) byId.delete(day.id);
        break;
      case "calendar_event_move":
        if (act.copyThenRemove) break;
        // A moved series takes its changed days along, else such a day would ring in both calendars.
        for (const day of [r, ...daysOf(r)]) byId.set(day.id, { ...day, calendarId: act.toCalendarId });
        break;
      case "calendar_event_answer": byId.set(r.id, { ...r, myAnswer: act.answer }); break;
    }
  }
  return [...byId.values()];
}

export type CalendarStage =
  | {
      at: "device";
      saved: boolean;
      wait: "sending" | "undo" | "offline" | "retry" | "other_window" | "behind" | "paused";
      nextAt?: number;
    }
  | {
      at: "server";
      key: string;
      writeId?: string;
      wait: "provider" | "retry" | "checking";
      attempts?: number;
      nextAt?: string;
    }
  | { at: "provider"; key: string; confirmedAt: string };

type RefusedChange = {
  key: string | null;
  word: CalendarWriteFault | CalendarRefusalWord;
  writeId: string | null;
  at: string;
};

function deviceStage(d: DeviceAct): CalendarStage {
  return {
    at: "device",
    saved: d.saved ?? true,
    wait: d.wait ?? "sending",
    ...(d.nextAt !== undefined && { nextAt: d.nextAt }),
  };
}

function markStage(w: CalendarWriteMark): CalendarStage {
  return {
    at: "server",
    key: w.key,
    writeId: w.id,
    wait: w.replyUnconfirmed ? "checking" : w.attempts && w.nextAttemptAt ? "retry" : "provider",
    ...(w.attempts !== undefined && { attempts: w.attempts }),
    ...(w.nextAttemptAt && { nextAt: w.nextAttemptAt }),
  };
}

type Receipt = CalendarSettlement & { key: string };

/**
 * Match a press across pages and its two parts. A receipt handed here is one whose record has not been read back
 * yet: it says the change waits at our server, and nothing more. Once the record is read back the record speaks
 * (its mark while the write is owed, the provider's proof where it came, nothing where neither is there), so the
 * queue hands a receipt on only until a later copy of its record is in the mirror, for a bounded time where none
 * comes, and never one whose write our server let go or found done.
 */
function changeFacts(
  records: readonly CalendarEventRecord[],
  device: readonly DeviceAct[],
  receipts: readonly Receipt[],
) {
  const open = new Set<string>();
  const byWrite = new Map<string, string>();
  const received = new Map<string, Receipt>();
  const here = new Map<string, CalendarStage>();
  const stages = new Map<CalendarEventAct, CalendarStage>();
  for (const record of records) {
    for (const mark of record.writes) {
      open.add(mark.key);
      if (mark.part === 2) open.add(mark.key.replace(/:2$/, ""));
      byWrite.set(mark.id, record.id);
      if (mark.state === "pending" && mark.act) stages.set(mark.act, markStage(mark));
    }
  }
  for (const receipt of receipts) {
    if (receipt.result.kind !== "taken" || receipt.result.write?.state !== "pending") continue;
    const ref = receipt.reference;
    const id = ref.type === "event" ? ref.id : byWrite.get(ref.id);
    if (!id) continue;
    const previous = received.get(id);
    if (!previous || previous.expiresAt <= receipt.expiresAt) received.set(id, receipt);
  }
  for (const d of device) {
    const stage = deviceStage(d);
    if ("eventId" in d.act) {
      stages.set(d.act, stage);
      here.set(d.act.eventId, stage);
    } else {
      const id = byWrite.get(d.act.writeId);
      if (id) here.set(id, stage);
    }
  }
  function eventStage(
    record: CalendarEventRecord,
    marks: readonly CalendarWriteMark[],
  ): CalendarStage | undefined {
    const local = here.get(record.id);
    if (local) return local;
    const receipt = received.get(record.id);
    const write = receipt?.result.write;
    const key = write?.key ?? receipt?.key;
    const match = receipt && marks.find((w) => w.key === key || w.id === write?.id);
    const pending = marks.length ? [...marks].reverse().find((w) => w.state === "pending") : undefined;
    const proof = record.lastApplied?.at === record.updatedAt ? record.lastApplied : undefined;
    if (receipt && !match && proof?.key !== key) {
      return { at: "server", key: key!, wait: "provider", ...(write && { writeId: write.id }) };
    }
    if (pending) return markStage(pending);
    if (proof && !open.has(proof.key) && !open.has(proof.key.replace(/:2$/, ""))) {
      return { at: "provider", key: proof.key, confirmedAt: proof.at };
    }
    return undefined;
  }
  return { eventStage, stages };
}
/** One act this device still holds, under the key it was pressed with. */
export interface DeviceAct {
  readonly key: string;
  readonly act: CalendarAct;
  readonly saved?: boolean;
  readonly wait?: Extract<CalendarStage,{at:"device"}>["wait"];
  readonly nextAt?: number;
}

type Answer = Extract<CalendarEventAct, { kind: "calendar_event_answer" }>;

export interface CalendarDeviceRefusal {
  readonly key?: string;
  readonly at?: string;
  readonly word: CalendarRefusalWord;
  readonly answer?: Answer;
}

type Update = Extract<CalendarEventAct, { kind: "calendar_event_update" }>;
const occurrenceEdit = (act: CalendarEventAct | null): act is Update & { scope: { kind: "occurrence"; at: string } } =>
  act?.kind === "calendar_event_update" && act.scope.kind === "occurrence";

export interface OccurrenceEdit {
  readonly stage?: CalendarStage;
  readonly at: string;
  readonly change: Update["change"];
  readonly waiting: "device" | "provider";
}

/**
 * An answer to one day of a series that has no changed copy of that day yet: it waits, and is refused, on that day
 * alone (`at`, the day's key). `answer` is what the day shows while it waits or stays unconfirmed.
 */
export interface DayAnswer {
  readonly stage?: CalendarStage;
  readonly at: string;
  readonly answer: CalendarEventRecord["myAnswer"];
  readonly waiting: "device" | "provider" | null;
  readonly refusal: CalendarWriteFault | CalendarRefusalWord | null;
  readonly refusedWriteId: string | null;
  readonly replyUnconfirmed?: true;
  /** What a refused answer asked for: a day that holds it since needs no word of the refusal. */
  readonly asked?: CalendarEventRecord["myAnswer"];
}

/** An answer of one day, named on the series' own record (the day has no record of its own). */
function dayAnswerOf(
  record: CalendarEventRecord | undefined,
  act: CalendarEventAct | null,
  answerChanged = false,
): Pick<DayAnswer, "at" | "answer"> | null {
  return act?.kind === "calendar_event_answer" && act.scope.kind === "occurrence" &&
    record && (act.eventId === record.id || answerChanged) && record.recurrenceId === "" && (!act.copy || sameAttendeeCopy(record, act))
    ? { at: act.scope.at, answer: act.answer }
    : null;
}

function isRecordAnswer(record: CalendarEventRecord, act: CalendarEventAct | null): boolean {
  return act?.kind === "calendar_event_answer" && act.eventId === record.id &&
    (!act.copy || sameAttendeeCopy(record, act)) &&
    (act.scope.kind === "record" || act.scope.at === record.recurrenceId);
}

/** An event as a view draws it: the record with every waiting write laid over, where it waits, and why one was refused. */
export interface EventWithWrites {
  readonly stage?: CalendarStage;
  readonly refusals?: readonly RefusedChange[];
  readonly record: CalendarEventRecord;
  /** The stored answer of an occurrence before waiting replies are applied. */
  readonly providerAnswer?: CalendarEventRecord["myAnswer"];
  readonly waiting: "device" | "provider" | null;
  /** The last refusal: the provider's (on the record's marks) or our server's (of an act from this device). */
  readonly refusal: CalendarWriteFault | CalendarRefusalWord | null;
  /** The refused write a view can send again or let go; `null` for a refusal of our server's, which left nothing. */
  readonly refusedWriteId: string | null;
  /** A new event our server refused and took no copy of: this device alone holds it. */
  readonly neverSent?: true;
  readonly replyUnconfirmed?: true;
  readonly removals?: readonly CalendarRemoveScope[];
  readonly occurrenceEdits?: readonly OccurrenceEdit[];
  /** Answers to single days of this series, each that day's own: the record's wait and refusal leave them out. */
  readonly answers?: readonly DayAnswer[];
}

/**
 * THE SELECTOR: each event with its writes. The provider's pending writes (the record's marks) are
 * laid over first, including an unconfirmed answer, then this device's own acts.
 * `refused` are this device's acts our server turned away, by event.
 */
export function eventsWithWrites(
  records: readonly CalendarEventRecord[], device: readonly DeviceAct[],
  refused: ReadonlyMap<string, CalendarDeviceRefusal> = new Map(),
  receipts: readonly Receipt[] = [],
): EventWithWrites[] {
  const original = new Map(records.map((r) => [r.id, r] as const));
  // A shelf where nothing waits goes back as it stands, rather than through an empty write queue.
  if (device.length === 0 && receipts.length === 0 && refused.size === 0 &&
      records.every((r) => r.writes.length === 0 && r.lastApplied === undefined)) {
    return Array.from(original.values(), (record) => ({
      record,
      ...(record.recurrenceId && { providerAnswer: record.myAnswer }),
      waiting: null,
      refusal: null,
      refusedWriteId: null,
    }));
  }
  const exceptionMarks = new Map<string, CalendarWriteMark[]>();
  for (const r of records) {
    if (!r.repeat) continue;
    for (const mark of r.writes) {
      if (mark.reason === "answer_changed") continue;
      const act = mark.act;
      const child = act?.kind === "calendar_event_update" || act?.kind === "calendar_event_answer" ? original.get(act.eventId) : undefined;
      if (!child?.recurrenceId || child.uid !== r.uid || child.calendarId !== r.calendarId) continue;
      const previous = exceptionMarks.get(child.id);
      if (previous) previous.push(mark);
      else exceptionMarks.set(child.id, [mark]);
    }
  }
  const pending = records.flatMap((r) =>
    r.writes.filter((w) => w.state === "pending" && w.act !== null).map((w) => w.act!),
  );
  const marksByRecord = new Map(records.map((record) => {
    const fromSeries = exceptionMarks.get(record.id);
    const marks = fromSeries ? [...record.writes, ...fromSeries].sort((a, b) => a.at.localeCompare(b.at)) : record.writes;
    const answer = [...marks].reverse().find((w) => isRecordAnswer(record, w.act));
    return [record.id, { marks, answer }] as const;
  }));
  const heldAnswers = records.flatMap((record) => {
    const answer = marksByRecord.get(record.id)?.answer;
    return answer?.reason === "answer_unconfirmed" && answer.act ? [answer.act] : [];
  });
  const base = applyCalendarActs(records, [...pending, ...heldAnswers]);
  const { eventStage, stages } = changeFacts(records, device, receipts);
  const local = device.flatMap(({ act }) => ("eventId" in act ? [act] : []));
  const localAnswers = new Set(local.flatMap((act) => {
    const record = original.get(act.eventId);
    return record && isRecordAnswer(record, act) ? [record.id] : [];
  }));
  const onDevice = new Set(
    local.filter((act) => {
      const record = original.get(act.eventId);
      return (!occurrenceEdit(act) || record?.recurrenceId) && dayAnswerOf(record, act) === null;
    }).map((act) => act.eventId),
  );
  const edits = pendingOccurrenceEdits(pending, local, original, stages);
  const shown = applyCalendarActs(base, local);
  const hidden = new Map<string, CalendarRemoveScope[]>();
  for (const act of [...pending, ...local]) {
    if (act.kind !== "calendar_event_delete" || act.hide || act.scope.kind === "record") continue;
    // The grid reads removals from the master, even when the press names a moved day.
    const selected = original.get(act.eventId);
    const series = selected?.recurrenceId && records.find(r =>
      r.calendarId === selected.calendarId && r.uid === selected.uid && !r.recurrenceId && r.repeat);
    const id = series ? series.id : act.eventId;
    const scopes = hidden.get(id);
    if (scopes) scopes.push(act.scope);
    else hidden.set(id, [act.scope]);
  }
  return shown.map((record) => {
    const provider = marksByRecord.get(record.id);
    const all = provider?.marks ?? [];
    const days = new Map<string, DayAnswer>();
    // Keep transient status off the serialized answer.
    function day(source: CalendarEventAct | null, value: DayAnswer) {
      if (source && value.waiting) Object.defineProperty(value, "stage", { value: stages.get(source) });
      days.set(value.at, value);
    }
    for (const w of all) {
      const act = dayAnswerOf(record, w.act, w.reason === "answer_changed");
      if (act === null) continue;
      const waiting = w.state === "pending";
      day(w.act, {
        at: act.at,
        answer: w.reason === "answer_changed" ? "none" : waiting || w.reason === "answer_unconfirmed" ? act.answer : null,
        waiting: waiting ? "provider" : null,
        refusal: waiting ? null : w.reason,
        refusedWriteId: waiting ? null : w.id,
        ...(waiting && w.replyUnconfirmed && { replyUnconfirmed: true }),
        ...(!waiting && w.reason !== "answer_changed" && { asked: act.answer }),
      });
    }
    const rejected = refused.get(record.id);
    const rejectedDay = dayAnswerOf(record, rejected?.answer ?? null);
    if (rejected && rejectedDay) days.set(rejectedDay.at, {
      at: rejectedDay.at, answer: null, waiting: null, refusal: rejected.word,
      refusedWriteId: null, asked: rejectedDay.answer,
    });
    for (const done of local) {
      const act = dayAnswerOf(record, done);
      if (act !== null) day(done, { at: act.at, answer: act.answer, waiting: "device", refusal: null, refusedWriteId: null });
    }
    const recordRefusal = rejected?.answer && !isRecordAnswer(record, rejected.answer)
      ? undefined : rejected?.word;
    const marks = days.size === 0 ? all : all.filter((w) => dayAnswerOf(record, w.act, w.reason === "answer_changed") === null);
    const answer = localAnswers.has(record.id) ? undefined : provider?.answer;
    const stored = original.get(record.id);
    let lastRefused = [...marks].reverse().find((w) => w.state === "refused" &&
      (w.reason !== "answer_unconfirmed" || w === answer) &&
      (w.reason !== "answer_unverified" ||
        (w === answer && w.act?.kind === "calendar_event_answer" && w.act.answer !== stored?.myAnswer)));
    // Recovery acts on the refusal that stopped the chain. Its followers never reached the provider.
    for (let hops = 0; lastRefused?.reason === "earlier_refused" && hops < marks.length; hops++) {
      const act: CalendarEventAct | null = lastRefused.act;
      if (!act || !("after" in act) || !act.after) break;
      const prior = marks.find(w => w.state === "refused" && w.key === act.after);
      if (!prior) break;
      lastRefused = prior;
    }
    const removals = hidden.get(record.id);
    const occurrenceEdits = edits.get(record.id);
    const stage = eventStage(record, all);
    const refusals: RefusedChange[] = all.flatMap((w) =>
      w.state === "refused" ? [{ key: w.key, word: w.reason ?? "unknown", writeId: w.id, at: w.at }] : [],
    );
    if (rejected)
      refusals.push({
        key: rejected.key ?? null,
        word: rejected.word,
        writeId: null,
        at: rejected.at ?? record.updatedAt,
      });
    if (refusals.length > 1) refusals.sort((a, b) => a.at.localeCompare(b.at));
    return {
      record,
      ...(stage && { stage }),
      ...(refusals.length && { refusals }),
      ...(stored?.recurrenceId && { providerAnswer: stored.myAnswer }),
      ...(removals && { removals }),
      ...(occurrenceEdits && { occurrenceEdits }),
      ...(days.size > 0 && { answers: [...days.values()] }),
      ...(answer?.state === "pending" && answer.replyUnconfirmed && { replyUnconfirmed: true }),
      waiting: onDevice.has(record.id) ? "device" : marks.some((w) =>
        w.state === "pending" && (record.recurrenceId || !occurrenceEdit(w.act))) ? "provider" : null,
      refusal: recordRefusal ?? lastRefused?.reason ?? null,
      refusedWriteId: recordRefusal !== undefined ? null : lastRefused?.id ?? null,
    };
  });
}

function pendingOccurrenceEdits(
  pending: readonly CalendarEventAct[],
  local: readonly CalendarEventAct[],
  original: ReadonlyMap<string, CalendarEventRecord>,
  stages: ReadonlyMap<CalendarEventAct, CalendarStage>,
) {
  const edits = new Map<string, OccurrenceEdit[]>();
  const add = (acts: readonly CalendarEventAct[], waiting: OccurrenceEdit["waiting"]) => {
    for (const act of acts) {
      if (!occurrenceEdit(act) || !original.get(act.eventId)?.repeat) continue;
      const edit = { at: act.scope.at, change: act.change, waiting, stage: stages.get(act) };
      const list = edits.get(act.eventId);
      if (list) list.push(edit);
      else edits.set(act.eventId, [edit]);
    }
  };
  add(pending, "provider");
  add(local, "device");
  return edits;
}

/**
 * The session's last key per event: an act on an event this device acted on before names that act
 * (`after`), so our server writes it only onto the copy the earlier act made.
 */
export class CalendarActKeys {
  private readonly last = new Map<string, string>();

  /** The act as it is pressed: `after` set where this session acted on the event before. */
  stamp(
    act: CalendarEventAct,
    key: string,
    options: { readonly remember?: boolean; readonly localPredecessor?: () => string | undefined } = {},
  ): CalendarEventAct {
    if (act.kind === "calendar_event_delete" && act.hide) return act;
    const localDraft = "base" in act && act.base === NOT_YET;
    if (options.remember === false && !localDraft) return act;
    const eventId = act.eventId;
    const prior = this.last.get(eventId) ?? (localDraft ? options.localPredecessor?.() : undefined);
    if (options.remember !== false) this.last.set(eventId, key);
    // Each RSVP uses the event or occurrence the person reviewed, including both versions for an exception.
    if (act.kind === "calendar_event_create" || act.kind === "calendar_event_answer" || prior === undefined) return act;
    // A move by copying uses the inspected source version and audience.
    if (act.kind === "calendar_event_move" && act.copyThenRemove) return act;
    // A scoped edit must still use the reviewed copies when it reaches the provider.
    if (act.kind === "calendar_event_update" && (act.scope.kind !== "record" || act.base.includes("/"))) return act;
    return { ...act, after: prior };
  }

  /** An act our server refused leaves nothing to follow: the next act on the event names none. */
  forget(eventId: string, key: string): void {
    if (this.last.get(eventId) === key) this.last.delete(eventId);
  }
}

export { hasCalendarCapabilities } from "./calendar-capabilities.js";
