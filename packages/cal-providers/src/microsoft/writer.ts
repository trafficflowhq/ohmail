import { providerOptions, refusalFor } from "../capabilities.js";
/**
 * Microsoft's calendar by Graph, written: a new event under a `transactionId` made from the write's
 * own key (Graph's own guard: the same id hands the first event back), a change and a removal
 * against the tag a reading stored (`If-Match`), and the account's own answer by Graph's three
 * answer calls. Built from Microsoft's own pages and tried against the bench's double; not tried
 * against Microsoft itself, and behind Microsoft's own switch. Graph sends invitations itself.
 *
 * A recurring edit uses the master and, for one day, the instance named by its original start.
 * A split creates the continuation before it shortens the original. A pasted call link and more
 * than one reminder are outside Graph's writable fields (Graph keeps neither as written),
 * and notes over a body in markup (the reader reads such a body as Graph's plain preview, so a
 * change of it would replace what the person never saw).
 */
import { portableMicrosoft } from "../portable.js";
import { createHash } from "node:crypto";
import {
  expandSeries,
  instant,
  momentOrUtc,
  MS_PER_DAY,
  recurrenceKeyOf,
  recurrenceKeyString,
  seriesOf,
  wallIn,
  type EventTime,
} from "@ohmail/cal-core";
import {
  addressOf,
  bearerOf,
  filled,
  isRecord,
  jsonOf,
  MAX_PROVIDER_ID_CHARS,
  pathSegment,
  type Json,
} from "../json-answers.js";
import { MAX_PAGES_PER_CALL, MAX_PAGE_LIMIT } from "../limits.js";
import type {
  AnswerDispatch,
  CalendarRef,
  CalendarWriter,
  ChangeItem,
  Connection,
  EventChange,
  EventDraft,
  SeriesContinuation,
  WriteAnswer,
  WriteAnswerRequest,
  WriteKey,
  WriteReply,
  WriteTarget,
} from "../port.js";
import { statusWord, type ProviderRefusal, type WriteRefusal } from "../refusals.js";
import {
  retryAfterMs,
  sendableTag,
  type HttpMethod,
  type HttpResponse,
  type Precondition,
} from "../request/index.js";
import { clockOf, sameTime } from "../series.js";
import {
  alreadyHolds,
  ordinarySharedChange,
  sameAudience,
  sameCancellationAudience,
} from "../write-compare.js";
import {
  dayOfSeries,
  previewWhereTooLong,
  recordOf,
  ruleOfRecurrence,
  seriesOfRecord,
  type SeriesClock,
} from "./convert.js";
import { bodyReplaceable, sameNotes } from "./notes.js";
import { graphBaseOf, insideBase } from "./graph.js";
import { graphAuthorization, stamp, type MicrosoftDeps } from "./reader.js";
import { dateOfTime, priorDate, recurrenceFor } from "../repeat-shapes.js";

type Refusal = {
  readonly ok: false;
  readonly reason: ProviderRefusal | WriteRefusal;
  readonly retryAfterMs: number | null;
};
const refused = (reason: ProviderRefusal | WriteRefusal, wait: number | null = null): Refusal => ({
  ok: false,
  reason,
  retryAfterMs: wait,
});
/** Done, as found: a write's own request was not what made it so (a refused precondition and a compare, an object already so). */
const answered = (items: readonly ChangeItem[]): WriteAnswer => ({ ok: true, items });
/** Done by the write's own request: what waits behind it may be re-based onto `items`. */
const wrote = (items: readonly ChangeItem[]): WriteAnswer => ({ ok: true, items, written: true });
type Upsert = Extract<ChangeItem, { kind: "upsert" }>;
type MatchTag = Extract<Precondition, { kind: "unchanged" }>;
type Master = {
  readonly item: Upsert;
  readonly raw: Json;
  readonly series: SeriesClock;
  readonly pre: MatchTag;
};
type Occurrence = {
  readonly item: Upsert;
  readonly raw: Json;
  readonly isException: boolean;
  readonly seriesId: string;
};
type ListedDay = { readonly id: string; readonly seriesId: string | null; readonly exact?: Json };
type AnswerSeries = { readonly series: SeriesClock; readonly item: Upsert; readonly raw: Json };
type SentAnswer = Exclude<AnswerDispatch, { phase: "ready" }>;
type Instance = Occurrence & { readonly pre: MatchTag };

const carriedFields = [
  "subject",
  "body",
  "location",
  "locations",
  "sensitivity",
  "showAs",
  "isReminderOn",
  "reminderMinutesBeforeStart",
  "responseRequested",
  "allowNewTimeProposals",
  "hideAttendees",
  "categories",
  "importance",
] as const;

const masterFields = [
  "id",
  "iCalUId",
  "type",
  "changeKey",
  "transactionId",
  "recurrence",
  "start",
  "end",
  "isAllDay",
  "originalStartTimeZone",
  "originalEndTimeZone",
  "isOrganizer",
  "isCancelled",
  "organizer",
  "attendees",
  "bodyPreview",
  "hasAttachments",
  "isOnlineMeeting",
  "onlineMeeting",
  "originalStart",
  "seriesMasterId",
  "occurrenceId",
  "cancelledOccurrences",
  "exceptionOccurrences",
  ...carriedFields,
].join(",");

const continuationFields = [
  "id",
  "iCalUId",
  "type",
  "changeKey",
  "transactionId",
  "recurrence",
  "start",
  "end",
  "isAllDay",
  "originalStartTimeZone",
  "originalEndTimeZone",
  "isOrganizer",
  "isCancelled",
  "organizer",
  "attendees",
  "subject",
  "body",
  "bodyPreview",
  "location",
  "showAs",
  "sensitivity",
  "onlineMeeting",
  "isReminderOn",
  "reminderMinutesBeforeStart",
  "createdDateTime",
].join(",");

const exceptionContentFields = [
  ...carriedFields,
  "bodyPreview",
  "isOnlineMeeting",
  "onlineMeeting",
  "onlineMeetingProvider",
  "onlineMeetingUrl",
  "isDraft",
] as const;

// Outlook can change availability and reminder settings on the attendee's copy when it records a reply.
const personalAnswerFields = new Set(["showAs", "isReminderOn", "reminderMinutesBeforeStart", "categories"]);
const answerContentFields = exceptionContentFields.filter((field) => !personalAnswerFields.has(field));

// The exact record also becomes the stored event when it confirms an answer.
const dayFields = [
  "id",
  "type",
  "changeKey",
  "seriesMasterId",
  "originalStart",
  "originalStartTimeZone",
  "originalEndTimeZone",
  "start",
  "end",
  "isAllDay",
  "isOrganizer",
  "isCancelled",
  "organizer",
  "attendees",
  "responseStatus",
  "createdDateTime",
  "lastModifiedDateTime",
  "hasAttachments",
  ...exceptionContentFields,
].join(",");

function recurrenceOf(raw: Json): { readonly pattern: Json; readonly range: Json } | null {
  const value = raw.recurrence;
  return isRecord(value) && isRecord(value.pattern) && isRecord(value.range)
    ? { pattern: value.pattern, range: value.range }
    : null;
}

function preconditionOf(raw: Json, header: string | null = null): MatchTag | null {
  const tag = filled(raw["@odata.etag"]) ?? header;
  return tag !== null && sendableTag(tag) ? { kind: "unchanged", tag } : null;
}

function matchesAnswerVersion(expected: string, item: Upsert, raw: Json): boolean {
  const key = filled(raw.changeKey);
  return item.version === expected || (key !== undefined && (expected === key || expected === `W/"${key}"`));
}

/** Graph may add defaults to a recurrence or an attendee when it returns the record. */
function submittedValuesMatch(expected: unknown, actual: unknown, exact = false): boolean {
  if (expected == null) return actual == null;
  if (Array.isArray(expected))
    return (
      Array.isArray(actual) &&
      expected.length === actual.length &&
      expected.every((item, index) => submittedValuesMatch(item, actual[index], exact))
    );
  if (isRecord(expected))
    return (
      isRecord(actual) &&
      (!exact || Object.keys(expected).length === Object.keys(actual).length) &&
      Object.entries(expected).every(([key, value]) => submittedValuesMatch(value, actual[key], exact))
    );
  return expected === actual;
}

function audienceOf(target: WriteTarget, item: Upsert, raw: Json): Refusal | null {
  if (raw.isOrganizer === false) return refused("read_only");
  const expected = target.audience;
  if (expected === undefined || !Array.isArray(raw.attendees) || item.audienceIncomplete)
    return refused("version_stale");
  const plain = { ...item.event, recurrenceId: null, rules: [], added: [], excluded: [] };
  return sameAudience(expected, plain) ? null : refused("version_stale");
}

/**
 * A day of a series names the series' organizer. Exchange may write that address in other letter case,
 * or in its internal form that is no mail address (read as none), on the day than on the series; only
 * two mail addresses that differ name another organizer.
 */
function sameOrganizer(day: Upsert, series: Upsert): boolean {
  const [a, b] = [day.event.organizer?.email, series.event.organizer?.email];
  return !a || !b || a.toLowerCase() === b.toLowerCase();
}

/** A master update may also mail any separately edited instances. */
function exceptionAudience(raw: Json, expected: WriteTarget["audience"]): boolean {
  const { exceptionOccurrences: instances } = raw;
  if (
    expected === undefined ||
    !Array.isArray(instances) ||
    raw["exceptionOccurrences@odata.nextLink"] !== undefined
  )
    return false;
  const allowed = new Set(expected.guests);
  if (expected.organizer !== null) allowed.add(expected.organizer);
  return instances.every((day) => {
    if (
      !isRecord(day) ||
      day.isOrganizer === false ||
      !Array.isArray(day.attendees) ||
      day.attendeesOmitted === true ||
      day["attendees@odata.nextLink"] !== undefined
    )
      return false;
    const organizer =
      isRecord(day.organizer) && isRecord(day.organizer.emailAddress)
        ? addressOf(day.organizer.emailAddress.address)
        : day.organizer === null
          ? null
          : undefined;
    return (
      organizer === expected.organizer &&
      day.attendees.every((entry) => {
        const address =
          isRecord(entry) && isRecord(entry.emailAddress) ? addressOf(entry.emailAddress.address) : undefined;
        return address !== undefined && allowed.has(address);
      })
    );
  });
}

/** Graph can advance the exception tag when it applies a master update. Seal its untouched fields. */
function exceptionSnapshotOf(day: Instance, body: Json): string {
  const protectedFields = new Set([
    "start",
    "end",
    "isAllDay",
    "originalStart",
    "originalStartTimeZone",
    "originalEndTimeZone",
    "attendees",
    "organizer",
    // Setting the primary location can replace Graph's entire locations collection.
    "locations",
  ]);
  const ignored = new Set(["@odata.context", "@odata.etag", "changeKey", "lastModifiedDateTime"]);
  for (const field of Object.keys(body)) if (!protectedFields.has(field)) ignored.add(field);
  if ("body" in body) ignored.add("bodyPreview");
  const unchanged = Object.fromEntries(Object.entries(day.raw).filter(([key]) => !ignored.has(key)));
  return snapshotOf(unchanged);
}

function snapshotOf(value: unknown): string {
  const canon = JSON.stringify(value, (_key, value: unknown) =>
    isRecord(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
  return createHash("sha256").update(canon).digest("hex");
}

function answerSnapshotOf(day: Occurrence): string {
  const { event } = day.item;
  return snapshotOf([
    event.start,
    event.end,
    event.status,
    event.organizer,
    day.raw.hasAttachments === true,
    answerContentFields.map((field) => day.raw[field] ?? null),
    event.attendees
      .map(({ email, uri, name, kind, role }) => JSON.stringify([email, uri, name, kind, role]))
      .sort(),
  ]);
}

function onlyConfirmedGuests(expected: WriteTarget["audience"], change: EventChange): boolean {
  if (change.attendees === undefined) return true;
  const allowed = new Set(expected?.guests);
  return change.attendees.every((entry) => allowed.has(entry.email.toLowerCase()));
}

/** An unanswered end can have landed. Only explicit refusals can lead to compensation. */
const definitelyRefused = (status: number): boolean => [400, 401, 403, 409, 412, 422].includes(status);

function segment(id: string): string | null {
  if (id === "" || id === "." || id === ".." || id.length > MAX_PROVIDER_ID_CHARS) return null;
  return pathSegment(id);
}

const pad = (n: number, w = 2): string => String(n).padStart(w, "0");
/** Midnight: a whole day starts and ends there. */
const MIDNIGHT = "00:00:00";

/** A time as Graph writes it: a clock time and the zone it is told in. A clock time with no zone is no time Graph keeps. */
function timeJson(t: EventTime, dayZone = "UTC"): Json | null {
  switch (t.kind) {
    case "date":
      return { dateTime: `${pad(t.year, 4)}-${pad(t.month)}-${pad(t.day)}T${MIDNIGHT}`, timeZone: dayZone };
    case "instant": {
      const iso = new Date(t.epochMs).toISOString();
      return { dateTime: iso.slice(0, 19), timeZone: "UTC" };
    }
    case "zoned": {
      const w = t.wall;
      return {
        dateTime: `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}`,
        timeZone: t.tzid,
      };
    }
    case "floating":
      return null;
  }
}

/** The fields of a draft or a change as Graph's event, field by field from the typed values. */
function bodyOf(f: EventChange, dayZone?: string): Json | "field_unwritable" | "repeat_unsupported" {
  const body: Json = {};
  if (f.rule !== undefined && f.rule !== null) return "repeat_unsupported";
  if (f.url !== undefined && f.url !== null && !providerOptions("microsoft").has("call_link"))
    return refusalFor("call_link");
  if (f.alarms !== undefined && f.alarms.length > 1 && !providerOptions("microsoft").has("reminders_many"))
    return refusalFor("reminders_many");
  if (f.summary !== undefined) body.subject = f.summary;
  if (f.description !== undefined) body.body = { contentType: "text", content: f.description ?? "" };
  if (f.location !== undefined) body.location = { displayName: f.location ?? "" };
  if (f.start !== undefined || f.end !== undefined) {
    if (f.start === undefined || f.end === undefined) return "field_unwritable";
    const start = timeJson(f.start, dayZone);
    const end = timeJson(f.end, dayZone);
    if (start === null || end === null || (f.start.kind === "date") !== (f.end.kind === "date"))
      return "field_unwritable";
    body.start = start;
    body.end = end;
    body.isAllDay = f.start.kind === "date";
  }
  if (f.busy !== undefined) body.showAs = f.busy ? "busy" : "free";
  if (f.private !== undefined) body.sensitivity = f.private ? "private" : "normal";
  if (f.attendees !== undefined) {
    body.attendees = f.attendees.map((p) => ({
      emailAddress: { address: p.email, ...(p.name === null ? {} : { name: p.name }) },
      type: p.resource === true ? "resource" : p.optional ? "optional" : "required",
    }));
  }
  if (f.alarms !== undefined) {
    body.isReminderOn = f.alarms.length > 0;
    if (f.alarms.length > 0) body.reminderMinutesBeforeStart = f.alarms[0];
  }
  return body;
}

/** A transactionId from the write's key: the same name on every attempt. */
function transactionOf(key: WriteKey): string | null {
  const h = key.hex;
  return /^[0-9a-f]{32}$/.test(h)
    ? `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
    : null;
}

export function makeWriter(deps: MicrosoftDeps): CalendarWriter {
  const offers = providerOptions("microsoft");
  const base = graphBaseOf(deps.graphBase);

  const stale = (status: number) => status === 412 || (deps.fixes === true && status === 409);
  function refusalOf(res: HttpResponse, gone: ProviderRefusal | WriteRefusal): Refusal {
    const wait = retryAfterMs(res, deps.clock);
    if (res.status >= 300 && res.status < 400) return refused("redirect_invalid");
    if (res.status === 401) return refused("sign_in_refused");
    if (res.status === 403) return refused("read_only");
    if (res.status === 404 || res.status === 410) return refused(gone);
    if (res.status === 400) return refused("field_unwritable");
    if (res.status === 429 || res.status === 509 || (res.status === 503 && wait !== null))
      return refused("throttled", wait);
    if (res.status >= 500) return refused("unavailable", wait);
    const reason = statusWord(res.status, deps);
    return refused(reason, reason === "unavailable" ? wait : null);
  }

  async function send(
    token: string,
    method: HttpMethod,
    url: string,
    body: Json | null,
    signal: AbortSignal,
    precondition?: Precondition,
    options?: { readonly beforeDispatch?: () => Promise<void>; readonly prefer?: string },
  ): Promise<HttpResponse | (Refusal & { readonly notDispatched?: true })> {
    const answer = await deps.http.request(url, {
      method,
      headers: {
        accept: "application/json",
        ...(body !== null && { "content-type": "application/json" }),
        ...(options?.prefer && { prefer: options.prefer }),
      },
      body: body === null ? null : JSON.stringify(body),
      auth: graphAuthorization(token, base),
      validators: null,
      ...(precondition === undefined ? {} : { precondition }),
      ...(options?.beforeDispatch && { beforeDispatch: options.beforeDispatch }),
      signal,
    });
    return answer.arrived
      ? answer
      : { ...refused(answer.reason), ...(answer.notDispatched && { notDispatched: true }) };
  }

  /** The event as the reader converts it, and Graph's raw record beside it. */
  function itemOf(res: HttpResponse): { readonly item: ChangeItem | null; readonly raw: Json } | null {
    const raw = jsonOf(res.body);
    if (raw === null) return null;
    const one = recordOf(raw, deps.zones, deps.clock.now());
    return { item: one.kind === "item" ? one.item : null, raw };
  }

  const eventUrl = (id: string): string => `${base.href}/me/events/${id}`;

  async function read(token: string, id: string, signal: AbortSignal): Promise<HttpResponse | Refusal> {
    return send(token, "GET", eventUrl(id), null, signal);
  }

  /** Read an occurrence by its own address for validation and storage. */
  async function readDay(token: string, id: string, signal: AbortSignal): Promise<HttpResponse | Refusal> {
    const uri = segment(id);
    if (uri === null) return refused("unreadable");
    const url = new URL(eventUrl(uri));
    url.searchParams.set("$select", dayFields);
    return send(token, "GET", url.href, null, signal);
  }

  async function readMaster(
    token: string,
    id: string,
    target: WriteTarget,
    signal: AbortSignal,
    exceptions = false,
    checkAudience = true,
  ): Promise<Master | Refusal> {
    const url = new URL(eventUrl(id));
    if (exceptions) {
      url.searchParams.set("$select", masterFields);
      url.searchParams.set("$expand", "exceptionOccurrences");
    }
    const res = await send(token, "GET", url.href, null, signal);
    if ("ok" in res) return res;
    if (res.status !== 200) return refusalOf(res, "event_gone");
    const raw = jsonOf(res.body);
    if (raw === null) return refused("unreadable");
    const master = seriesOfRecord(raw, deps.zones, deps.clock.now());
    if (typeof master === "string" || master.item.id !== target.id) return refused("version_stale");
    const audience = checkAudience
      ? audienceOf(target, master.item, raw)
      : raw.isOrganizer === true
        ? null
        : refused("read_only");
    if (audience !== null) return audience;
    const pre = preconditionOf(raw, res.header("etag"));
    return pre === null ? refused("version_unknown") : { ...master, raw, pre };
  }

  async function cancelChangedSeries(
    token: string,
    id: string,
    target: WriteTarget,
    signal: AbortSignal,
  ): Promise<WriteAnswer> {
    const reviewed = target.seriesCancellation!;
    const master = await readMaster(token, id, target, signal, true, false);
    if ("ok" in master)
      return master.reason === "event_gone" ? answered([{ kind: "gone", id: target.id }]) : master;
    const listsMatch = (held: Master) => {
      const live = held.raw.exceptionOccurrences;
      return (
        held.item.version === target.version &&
        Array.isArray(live) &&
        !held.raw[["exceptionOccurrences", "odata.nextLink"].join("@")] &&
        live.length === reviewed.overrides.length &&
        reviewed.overrides.every(
          (entry) =>
            live.filter(
              (day) =>
                isRecord(day) &&
                day.id === entry.id &&
                (day["@odata.etag"] === entry.version || day.changeKey === entry.version),
            ).length === 1,
        )
      );
    };
    if (!listsMatch(master)) return refused("version_stale");
    const items = [master.item];
    for (const entry of reviewed.overrides) {
      const key = segment(entry.id);
      if (!key) return refused("version_stale");
      const response = await read(token, key, signal);
      if ("ok" in response) return response;
      const raw = jsonOf(response.body);
      const day = recordOf(raw, deps.zones, deps.clock.now());
      if (
        response.status !== 200 ||
        day.kind !== "day" ||
        !day.changed ||
        day.seriesId !== target.id ||
        day.id !== entry.id ||
        day.raw.isOrganizer !== true
      )
        return refused("version_stale");
      const found = dayOfSeries(day, master.series, deps.zones, deps.clock.now())?.item;
      if (
        !found ||
        typeof found === "string" ||
        (found.version !== entry.version && day.raw.changeKey !== entry.version)
      )
        return refused("version_stale");
      items.push(found);
    }
    if (!sameCancellationAudience(target.audience, items)) return refused("version_stale");
    const current = await readMaster(token, id, target, signal, true, false);
    if ("ok" in current) return current;
    if (!listsMatch(current)) return refused("version_stale");
    const sent = await send(
      token,
      "POST",
      `${eventUrl(id)}/cancel`,
      { comment: reviewed.message },
      signal,
      current.pre,
    );
    if ("ok" in sent) return sent;
    if (sent.status === 202 || sent.status === 200 || sent.status === 204)
      return wrote([{ kind: "gone", id: target.id }]);
    return sent.status === 412 ? refused("version_stale") : refusalOf(sent, "event_gone");
  }

  const keyOf = (time: EventTime): string => recurrenceKeyString(recurrenceKeyOf(time, deps.zones));

  function occurrenceOf(
    raw: unknown,
    target: WriteTarget,
    series: SeriesClock,
    checkSeries = true,
  ): Occurrence | Refusal | null {
    const record = recordOf(raw, deps.zones, deps.clock.now());
    if (record.kind !== "day" || (checkSeries && record.seriesId !== target.id) || target.occurrence === null)
      return null;
    const day = dayOfSeries({ ...record, changed: true }, series, deps.zones, deps.clock.now());
    if (day === null || keyOf(day.seen.originalStart) !== keyOf(target.occurrence)) return null;
    if (day.item === null || typeof day.item === "string") return refused("unreadable");
    return { item: day.item, raw: record.raw, isException: record.changed, seriesId: record.seriesId };
  }

  function instanceOf(
    raw: unknown,
    target: WriteTarget,
    series: SeriesClock,
    subset = false,
  ): Instance | Refusal | null {
    const day = occurrenceOf(raw, target, series);
    if (!day || "ok" in day) return day;
    const audience = subset
      ? day.item.audienceIncomplete ||
        !exceptionAudience({ exceptionOccurrences: [day.raw] }, target.audience)
        ? refused("version_stale")
        : null
      : audienceOf(target, day.item, day.raw);
    if (audience !== null) return audience;
    const pre = preconditionOf(day.raw);
    return pre === null ? refused("version_unknown") : { ...day, pre };
  }

  async function answerableInstanceOf(
    token: string,
    raw: unknown,
    target: WriteTarget,
    master: AnswerSeries,
    id: string,
    listedSeries: string | null,
    alreadySent: boolean,
    signal: AbortSignal,
  ): Promise<Occurrence | Refusal> {
    const day = occurrenceOf(raw, target, master.series, false);
    if (day === null) return refused("version_stale");
    if ("ok" in day) return day;
    if (day.item.id !== id || day.raw.isOrganizer !== false) return refused("version_stale");
    const alias = segment(day.seriesId);
    if (alias === null) return refused("version_stale");
    if (day.seriesId !== target.id && day.seriesId !== listedSeries) {
      // The different spelling must resolve to the same master.
      const found = await read(token, alias, signal);
      if ("ok" in found) return found;
      if (found.status !== 200) return refusalOf(found, "version_stale");
      const series = jsonOf(found.body);
      if (series?.type !== "seriesMaster" || series.id !== target.id) return refused("version_stale");
    }
    if (alreadySent) return day;
    if (day.raw.isCancelled === true || master.raw.isCancelled === true) return refused("version_stale");
    const reviewed = target.exception;
    if (reviewed) {
      if (
        !day.isException ||
        day.item.id !== reviewed.id ||
        !matchesAnswerVersion(reviewed.version, day.item, day.raw)
      )
        return refused("version_stale");
    } else if (
      day.isException &&
      (!exceptionKeepsSchedule(day, master.item.event) || !exceptionKeepsContent(day, master))
    ) {
      return refused("version_stale");
    }
    // Graph's response action cannot take a conditional tag.
    return day;
  }

  /** The series' instances list supplies identity. A point read supplies the event. */
  async function listedDayOf(
    token: string,
    raw: unknown,
    target: WriteTarget,
    series: SeriesClock,
    signal: AbortSignal,
  ): Promise<ListedDay | Refusal | null> {
    if (
      !isRecord(raw) ||
      (raw.type !== "occurrence" && raw.type !== "exception") ||
      raw["@removed"] !== undefined ||
      target.occurrence === null
    )
      return null;
    const expected = keyOf(target.occurrence);
    const id = filled(raw.id);
    if (id === undefined || segment(id) === null) return null;
    const seriesId = filled(raw.seriesMasterId) ?? null;
    const matchesDay = (identity: Json): boolean => {
      const day = recordOf({ ...identity, seriesMasterId: target.id }, deps.zones, deps.clock.now());
      if (day.kind !== "day") return false;
      const named = dayOfSeries({ ...day, changed: false }, series, deps.zones, deps.clock.now());
      return named !== null && keyOf(named.seen.originalStart) === expected;
    };
    if (matchesDay(raw)) return { id, seriesId };
    // A generated occurrence can name its slot by its start. An exception needs its original start.
    if (typeof raw.originalStart === "string" || (raw.type === "occurrence" && isRecord(raw.start)))
      return null;
    const point = await readDay(token, id, signal);
    if ("ok" in point) return point;
    if (point.status !== 200) return refusalOf(point, "version_stale");
    const exact = jsonOf(point.body);
    if (exact?.id !== id) return refused("unreadable");
    return matchesDay(exact) ? { id, seriesId, exact } : null;
  }

  async function answerableDay(
    token: string,
    listed: ListedDay,
    target: WriteTarget,
    master: AnswerSeries,
    alreadySent: boolean,
    signal: AbortSignal,
  ): Promise<Occurrence | Refusal> {
    let exact: unknown = listed.exact;
    if (exact === undefined) {
      const point = await readDay(token, listed.id, signal);
      if ("ok" in point) return point;
      if (point.status !== 200) return refusalOf(point, "version_stale");
      exact = jsonOf(point.body);
    }
    return answerableInstanceOf(
      token,
      exact,
      target,
      master,
      listed.id,
      listed.seriesId,
      alreadySent,
      signal,
    );
  }

  function exceptionKeepsContent(day: Occurrence, master: AnswerSeries): boolean {
    const guests = (item: Upsert) =>
      item.event.attendees
        .map(({ email, uri, role, kind }) => JSON.stringify([email ?? uri, role, kind]))
        .sort();
    return (
      day.raw.hasAttachments !== true &&
      master.raw.hasAttachments !== true &&
      Array.isArray(day.raw.attendees) &&
      Array.isArray(master.raw.attendees) &&
      !day.item.audienceIncomplete &&
      !master.item.audienceIncomplete &&
      submittedValuesMatch(guests(master.item), guests(day.item), true) &&
      exceptionContentFields.every((field) => submittedValuesMatch(master.raw[field], day.raw[field], true))
    );
  }

  function exceptionKeepsSchedule(day: Occurrence, masterEvent: Master["item"]["event"]): boolean {
    const [series] = seriesOf([masterEvent], deps.zones);
    const start = day.item.event.start;
    const end = day.item.event.end;
    if (series === undefined || start === null || end === null) return false;
    const sameDate = (a: EventTime, b: EventTime): boolean =>
      a.kind === "date" && b.kind === "date" && a.year === b.year && a.month === b.month && a.day === b.day;
    const sameInstant = (a: EventTime, b: EventTime): boolean =>
      Number.isFinite(momentOrUtc(a, deps.zones)) &&
      momentOrUtc(a, deps.zones) === momentOrUtc(b, deps.zones);
    const sameScheduleTime = day.raw.isAllDay === true ? sameDate : sameInstant;
    const originalStart = day.item.event.recurrenceId;
    if (originalStart === null) return false;
    const at = momentOrUtc(originalStart, deps.zones);
    const found = expandSeries(series, { startMs: at - 1, endMs: at + 1, viewerZone: "Etc/UTC" }, deps.zones);
    const key = keyOf(originalStart);
    return (
      !found.capped &&
      found.occurrences.some(
        (expected) =>
          recurrenceKeyString(expected.key) === key &&
          sameScheduleTime(expected.start, start) &&
          sameScheduleTime(expected.end, end),
      )
    );
  }

  async function uniqueMatch<T extends object, Empty = never>(
    token: string,
    first: string,
    match: (raw: unknown) => T | Refusal | null | Promise<T | Refusal | null>,
    signal: AbortSignal,
    missing: "version_stale" | "event_gone" = "version_stale",
    scan?: { empty: Empty },
  ): Promise<T | Refusal | Empty> {
    // Only a complete transaction scan may certify absence for another create.
    let selected: T | null = null;
    let url = first;
    const seen = new Set<string>();
    for (let page = 0; page < MAX_PAGES_PER_CALL; page++) {
      seen.add(url);
      const res = await send(token, "GET", url, null, signal);
      if ("ok" in res) return res;
      if (res.status !== 200) return refusalOf(res, "event_gone");
      const answer = jsonOf(res.body);
      if (!Array.isArray(answer?.value)) return refused("unreadable");
      for (const raw of answer.value) {
        const hit = await match(raw);
        if (hit === null) continue;
        if ("ok" in hit) return hit as Refusal;
        if (selected !== null) return refused(scan ? "version_unknown" : "version_stale");
        selected = hit;
      }
      if (!scan && selected !== null) return selected;
      const next = answer["@odata.nextLink"];
      if (next === undefined || next === null) return selected ?? (scan ? scan.empty : refused(missing));
      if (typeof next !== "string" || !insideBase(next, base) || seen.has(next))
        return refused("page_link_refused");
      url = next;
    }
    return refused("page_link_refused");
  }

  function findInstance<T extends object>(
    token: string,
    id: string,
    target: WriteTarget,
    signal: AbortSignal,
    match: (raw: unknown) => T | Refusal | null | Promise<T | Refusal | null>,
    missing?: "version_stale" | "event_gone",
    startsAt?: number,
  ): Promise<T | Refusal> {
    const at = startsAt ?? (target.occurrence === null ? NaN : momentOrUtc(target.occurrence, deps.zones));
    if (!Number.isFinite(at)) return Promise.resolve(refused("version_stale"));
    const url = new URL(`${eventUrl(id)}/instances`);
    // Include nearby UTC times for all-day events whose original start is midnight on their own clock.
    url.searchParams.set("startDateTime", stamp(at - MS_PER_DAY));
    url.searchParams.set("endDateTime", stamp(at + 2 * MS_PER_DAY));
    return uniqueMatch(token, url.href, match, signal, missing);
  }

  function readInstance(
    token: string,
    id: string,
    target: WriteTarget,
    series: SeriesClock,
    signal: AbortSignal,
  ) {
    return findInstance(token, id, target, signal, (raw) => instanceOf(raw, target, series));
  }

  const awaitingAnswer = { ok: true, items: [], answerPending: true } as const;

  async function sendAnswer(
    token: string,
    id: string,
    source: string,
    req: WriteAnswerRequest,
    signal: AbortSignal,
    review?: Pick<SentAnswer, "seriesAlias" | "startsAt" | "answerSnapshot">,
  ): Promise<SentAnswer | Refusal> {
    const uri = segment(id);
    if (uri === null) return refused("not_found");
    if (signal.aborted) return refused("timeout");
    const sending = {
      phase: "sending",
      id,
      source,
      ...review,
    } as const;
    // Earlier builds could dispatch without a receipt. Reconcile their retries without sending again.
    if (req.retry && req.dispatch?.phase !== "ready") {
      await req.rememberDispatch?.(sending);
      return sending;
    }
    let dispatched = false;
    const remember = req.rememberDispatch;
    const beforeDispatch =
      remember &&
      (async () => {
        await remember(sending);
        dispatched = true;
      });
    const call = { ACCEPTED: "accept", TENTATIVE: "tentativelyAccept", DECLINED: "decline" }[req.reply];
    const res = await send(
      token,
      "POST",
      `${eventUrl(uri)}/${call}`,
      { sendResponse: true },
      signal,
      undefined,
      { beforeDispatch },
    );
    if ("ok" in res) {
      if (dispatched && res.notDispatched) await remember?.({ phase: "ready" }, sending);
      return dispatched && !res.notDispatched ? sending : res;
    }
    if (res.status === 202 || res.status === 200) {
      const accepted = { ...sending, phase: "accepted" } as const;
      await req.rememberDispatch?.(accepted, sending);
      return accepted;
    }
    if (definitelyRefused(res.status) || res.status === 404 || res.status === 410 || res.status === 429) {
      await req.rememberDispatch?.({ phase: "ready" }, sending);
      if (res.status === 409 || res.status === 412) return refused("version_stale");
      if (res.status === 422) return refused("field_unwritable");
      if (res.status === 400 || res.status === 403) {
        const error = jsonOf(res.body)?.error;
        const code = isRecord(error) && typeof error.code === "string" ? error.code.toLowerCase() : "";
        switch (code) {
          case "authorization_requestdenied":
          case "insufficientprivileges":
            return refused("answer_scope_missing");
          case "errorcalendariscancelledforaccept":
          case "errorcalendariscancelledfordecline":
          case "errorcalendariscancelledfortentative":
          case "erroritemnotfound":
            return refused("event_gone");
          case "errorcalendarisorganizerforaccept":
          case "errorcalendarisorganizerfordecline":
          case "errorcalendarisorganizerfortentative":
            return refused("read_only");
        }
      }
      return refusalOf(res, "event_gone");
    }
    return sending;
  }

  async function confirmAnswer(
    token: string,
    target: WriteTarget,
    dispatch: SentAnswer,
    master: AnswerSeries | null,
    reply: WriteReply,
    signal: AbortSignal,
    observe?: true,
  ): Promise<WriteAnswer> {
    const id = segment(dispatch.id);
    if (id === null || dispatch.source !== target.id || (!master && dispatch.id !== target.id))
      return observe ? refused("unreadable") : awaitingAnswer;
    const after = master ? await readDay(token, dispatch.id, signal) : await read(token, id, signal);
    if ("ok" in after) return observe ? after : awaitingAnswer;
    const missing = after.status === 404 || after.status === 410;
    if (missing && master && target.occurrence !== null) {
      const replacement = await confirmReplacementAnswer(
        token,
        target,
        dispatch,
        master,
        reply,
        signal,
        observe,
      );
      if (replacement !== null) return replacement;
    }
    if (missing && reply === "DECLINED" && dispatch.phase === "accepted" && dispatch.removed) {
      if (target.occurrence === null) return answered([{ kind: "gone", id: dispatch.id }]);
      if (master?.item.event.uid) {
        return answered([
          { kind: "cancelled_occurrence", uid: master.item.event.uid, originalStart: target.occurrence },
        ]);
      }
    }
    if (after.status !== 200) return observe ? refusalOf(after, "event_gone") : awaitingAnswer;
    if (master) {
      const day = await answerableInstanceOf(
        token,
        jsonOf(after.body),
        target,
        master,
        dispatch.id,
        dispatch.seriesAlias ?? null,
        true,
        signal,
      );
      if ("ok" in day) return observe ? day : awaitingAnswer;
      return confirmDayAnswer(day, dispatch, master, reply, observe);
    }
    const found = itemOf(after)?.item ?? null;
    if (found?.kind !== "upsert" || found.id !== dispatch.id)
      return observe ? refused("unreadable") : awaitingAnswer;
    if (observe && found.selfResponse === undefined) return refused("unreadable");
    return found.selfResponse === reply ? answered([found]) : awaitingAnswer;
  }

  function confirmDayAnswer(
    day: Occurrence,
    dispatch: SentAnswer,
    master: AnswerSeries,
    reply: WriteReply,
    observe?: true,
  ): WriteAnswer {
    if (dispatch.answerSnapshot !== undefined && dispatch.answerSnapshot !== answerSnapshotOf(day)) {
      return { ok: true, items: [day.item], answerChanged: true };
    }
    if (!sameOrganizer(day.item, master.item) || (observe && day.item.selfResponse === undefined))
      return observe ? refused("unreadable") : awaitingAnswer;
    return day.item.selfResponse === reply ? answered([day.item]) : awaitingAnswer;
  }

  /** A replaced Graph instance is the same occurrence only if the exact new copy proves it. */
  async function confirmReplacementAnswer(
    token: string,
    target: WriteTarget,
    dispatch: SentAnswer,
    master: AnswerSeries,
    reply: WriteReply,
    signal: AbortSignal,
    observe?: true,
  ): Promise<WriteAnswer | null> {
    const source = segment(target.id);
    const organizer = master.item.event.organizer?.email;
    if (source === null || !organizer) return observe ? refused("unreadable") : awaitingAnswer;
    const listed = await findInstance(
      token,
      source,
      target,
      signal,
      // The list names the day; the day read whole below is what is checked.
      async (raw) => {
        const found = await listedDayOf(token, raw, target, master.series, signal);
        return found && !("ok" in found) && found.id === dispatch.id ? null : found;
      },
      "event_gone",
      dispatch.startsAt,
    );
    if ("ok" in listed) return listed.reason === "event_gone" ? null : observe ? listed : awaitingAnswer;
    const exact = await answerableDay(token, listed, target, master, true, signal);
    if ("ok" in exact) return observe ? exact : awaitingAnswer;
    if (dispatch.answerSnapshot === undefined && exact.item.event.organizer?.email !== organizer)
      return observe ? refused("unreadable") : awaitingAnswer;
    return confirmDayAnswer(exact, dispatch, master, reply, observe);
  }

  async function reviewedAnswerDay(
    token: string,
    id: string,
    reviewedId: string,
    target: WriteTarget,
    master: AnswerSeries,
    alreadySent: boolean,
    signal: AbortSignal,
  ): Promise<Occurrence | Refusal> {
    const point = await readDay(token, reviewedId, signal);
    if ("ok" in point) return point;
    if (point.status !== 200) return refusalOf(point, "version_stale");
    const exact = jsonOf(point.body);
    const day = occurrenceOf(exact, target, master.series, false);
    if (!day || "ok" in day || day.item.id !== reviewedId || day.seriesId === target.id) {
      return answerableInstanceOf(token, exact, target, master, reviewedId, null, alreadySent, signal);
    }
    const startsAt = day.item.event.start ? momentOrUtc(day.item.event.start, deps.zones) : NaN;
    const listed = await findInstance(
      token,
      id,
      target,
      signal,
      (raw) => {
        if (!isRecord(raw) || raw.id !== reviewedId) return null;
        return listedDayOf(token, raw, target, master.series, signal);
      },
      "event_gone",
      Number.isFinite(startsAt) ? startsAt : undefined,
    );
    if ("ok" in listed && listed.reason !== "event_gone") return listed;
    // Read the verified ID again after the list so the revision check is next to dispatch.
    return answerableDay(
      token,
      {
        id: reviewedId,
        seriesId: "ok" in listed ? null : listed.seriesId,
        ...(!("ok" in listed) && listed.exact && { exact: listed.exact }),
      },
      target,
      master,
      alreadySent,
      signal,
    );
  }

  async function answerInstance(
    token: string,
    id: string,
    raw: Json | undefined,
    target: WriteTarget,
    req: WriteAnswerRequest,
    signal: AbortSignal,
  ): Promise<WriteAnswer> {
    if (!raw || raw.isOrganizer !== false) return refused("read_only");
    // Graph can change the series version without changing the selected occurrence.
    const parsed = seriesOfRecord(raw, deps.zones, deps.clock.now());
    if (typeof parsed === "string" || parsed.item.id !== target.id) return refused("version_stale");
    const master = { ...parsed, raw };
    if (req.dispatch && req.dispatch.phase !== "ready")
      return confirmAnswer(token, target, req.dispatch, master, req.reply, signal, req.observeReply);
    // A reviewed exception already names the event, even if it moved outside the original slot's range.
    const instance = async (alreadySent: boolean): Promise<Occurrence | Refusal> => {
      if (target.exception) {
        const { id: reviewedId, occurrence } = target.exception;
        if (target.occurrence === null || keyOf(occurrence) !== keyOf(target.occurrence))
          return refused("version_stale");
        return reviewedAnswerDay(token, id, reviewedId, target, master, alreadySent, signal);
      }
      const listed = await findInstance(token, id, target, signal, (raw) =>
        listedDayOf(token, raw, target, master.series, signal),
      );
      return "ok" in listed ? listed : answerableDay(token, listed, target, master, alreadySent, signal);
    };
    if (req.observeReply) {
      const day = await instance(true);
      if ("ok" in day) return day;
      return confirmAnswer(
        token,
        target,
        { phase: "sending", id: day.item.id, source: target.id, seriesAlias: day.seriesId },
        master,
        req.reply,
        signal,
        true,
      );
    }
    let day = await instance(false);
    if ("ok" in day) {
      if (!req.retry || req.dispatch?.phase === "ready" || day.reason !== "version_stale") return day;
      day = await instance(true);
      if ("ok" in day) return day;
      if (!day.isException || (target.exception && day.item.id !== target.exception.id))
        return refused("version_stale");
    }
    if (!sameOrganizer(day.item, master.item)) return refused("version_stale");
    if (day.item.selfResponse === req.reply) return answered([day.item]);
    const alias = day.seriesId === target.id ? undefined : day.seriesId;
    const start = target.exception && day.item.event.start;
    const startsAt = start ? momentOrUtc(start, deps.zones) : NaN;
    const sent = await sendAnswer(token, day.item.id, target.id, req, signal, {
      ...(alias && { seriesAlias: alias }),
      ...(Number.isFinite(startsAt) && { startsAt }),
      answerSnapshot: answerSnapshotOf(day),
    });
    return "ok" in sent ? sent : confirmAnswer(token, target, sent, master, req.reply, signal);
  }

  async function readException(
    token: string,
    target: WriteTarget,
    master: Master,
    signal: AbortSignal,
    subset = false,
  ): Promise<Instance | Refusal> {
    const exception = target.exception;
    const id = exception && segment(exception.id);
    if (
      !exception ||
      !id ||
      (target.occurrence !== null && keyOf(target.occurrence) !== keyOf(exception.occurrence))
    )
      return refused("version_stale");
    const res = await read(token, id, signal);
    if ("ok" in res) return res;
    if (res.status !== 200) return refusalOf(res, "event_gone");
    const selected = { ...target, occurrence: exception.occurrence };
    const day = instanceOf(jsonOf(res.body), selected, master.series, subset);
    if (day !== null && "ok" in day) return day;
    return day?.isException && day.item.id === exception.id && day.item.event.status !== "CANCELLED"
      ? day
      : refused("version_stale");
  }

  function matchesException(day: Instance, target: WriteTarget): boolean {
    const version = target.exception?.version;
    return version !== undefined && (day.item.version === version || day.raw.changeKey === version);
  }

  function selectedStillListed(master: Master, day: Instance): boolean {
    const { exceptionOccurrences } = master.raw;
    if (!Array.isArray(exceptionOccurrences)) return false;
    const listed = exceptionOccurrences.filter((raw: unknown) => isRecord(raw) && raw.id === day.item.id);
    if (listed.length !== 1) return false;
    const [raw] = listed;
    return (
      raw["@odata.etag"] === day.pre.tag ||
      (typeof day.raw.changeKey === "string" && raw.changeKey === day.raw.changeKey)
    );
  }

  function splitCanReplace(master: Master, target: WriteTarget): boolean {
    const { exception } = target;
    if (!exception) return !hasSeriesChanges(master);
    const { cancelledOccurrences: cancelled, exceptionOccurrences: exceptions } = master.raw;
    if (
      !Array.isArray(cancelled) ||
      cancelled.length ||
      !Array.isArray(exceptions) ||
      exceptions.length !== 1 ||
      master.raw["exceptionOccurrences@odata.nextLink"] !== undefined
    )
      return false;
    const raw = exceptions[0];
    const selected = { ...target, occurrence: exception.occurrence };
    const day = instanceOf(raw, selected, master.series, true);
    return (
      day !== null &&
      !("ok" in day) &&
      day.item.id === exception.id &&
      day.isException &&
      matchesException(day, target)
    );
  }

  function splitDate(master: Master, target: WriteTarget): string | null {
    if (target.occurrence === null) return null;
    const at = momentOrUtc(target.occurrence, deps.zones);
    if (!Number.isFinite(at)) return null;
    const local =
      master.series.wholeDays || master.series.zone === null
        ? dateOfTime(instant(at))
        : wallIn(at, master.series.zone, deps.zones);
    return local === null ? null : priorDate(local);
  }

  function hasSeriesChanges(master: Master): boolean {
    const { cancelledOccurrences: cancelled, exceptionOccurrences: exceptions } = master.raw;
    return (
      !Array.isArray(cancelled) ||
      !Array.isArray(exceptions) ||
      cancelled.length > 0 ||
      exceptions.length > 0 ||
      master.raw["exceptionOccurrences@odata.nextLink"] !== undefined
    );
  }

  /** A title or guest override leaves the old schedule in place. Require every day as originally generated. */
  function exceptionsKeepSchedule(master: Master): boolean {
    const { cancelledOccurrences: cancelled, exceptionOccurrences: exceptions } = master.raw;
    if (
      !Array.isArray(cancelled) ||
      cancelled.length > 0 ||
      !Array.isArray(exceptions) ||
      exceptions.length > MAX_PAGE_LIMIT ||
      master.raw["exceptionOccurrences@odata.nextLink"] !== undefined
    )
      return false;
    const [series] = seriesOf([master.item.event], deps.zones);
    if (series === undefined) return false;
    return exceptions.every((raw) => {
      if (!isRecord(raw) || raw.isCancelled !== false) return false;
      const exception = recordOf(raw, deps.zones, deps.clock.now());
      if (exception.kind !== "day" || !exception.changed || exception.seriesId !== master.item.id)
        return false;
      const day = dayOfSeries(exception, master.series, deps.zones, deps.clock.now());
      if (day?.item == null || typeof day.item === "string") return false;
      const { start, end, status } = day.item.event;
      if (start === null || end === null || status === "CANCELLED") return false;
      const at = momentOrUtc(day.seen.originalStart, deps.zones);
      const found = expandSeries(
        series,
        { startMs: at - 1, endMs: at + 1, viewerZone: "Etc/UTC" },
        deps.zones,
      );
      const key = keyOf(day.seen.originalStart);
      return (
        !found.capped &&
        found.occurrences.some(
          (expected) =>
            recurrenceKeyString(expected.key) === key &&
            sameTime(expected.start, start) &&
            sameTime(expected.end, end),
        )
      );
    });
  }

  function continuationBody(
    master: Master,
    target: WriteTarget,
    after: SeriesContinuation,
  ): { readonly body: Json } | Refusal {
    if (
      master.raw.hasAttachments === true ||
      master.raw.isOnlineMeeting === true ||
      master.item.event.url !== null
    )
      return refused("field_unwritable");
    const recurrence = recurrenceFor(after.rule, after.start, deps.zones);
    if (recurrence === null) return refused("repeat_unsupported");
    const fields = after.event?.attendees;
    if (fields !== undefined) {
      const guests = target.audience?.guests ?? [];
      const wanted = new Set(fields.map(({ email }) => email.toLowerCase()));
      if (
        wanted.size !== fields.length ||
        wanted.size !== guests.length ||
        !guests.every((guest) => wanted.has(guest))
      )
        return refused("version_stale");
    }
    const { rule: _rule, attendees: _attendees, organizer: _organizer, ...named } = after.change;
    const change = bodyOf({ ...named, start: after.start, end: after.end });
    if (typeof change === "string") return refused(change);
    // Keep the provider's unchanged fields, including rich notes and resource attendee types.
    const body: Json = {};
    for (const field of carriedFields) {
      if (master.raw[field] !== undefined && master.raw[field] !== null) body[field] = master.raw[field];
    }
    if (after.change.location !== undefined) delete body.locations;
    body.attendees = Array.isArray(master.raw.attendees)
      ? master.raw.attendees
          .filter(
            (attendee) =>
              isRecord(attendee) &&
              isRecord(attendee.emailAddress) &&
              addressOf(attendee.emailAddress.address) !== target.audience?.organizer,
          )
          .map(({ emailAddress, type }) => ({ emailAddress, type }))
      : [];
    return { body: { ...body, ...change, recurrence } };
  }

  function continuationOf(raw: Json, target: WriteTarget, after: SeriesContinuation): Upsert | Refusal {
    const record = recordOf(raw, deps.zones, deps.clock.now());
    if (
      record.kind !== "item" ||
      record.item.kind !== "upsert" ||
      raw.type !== "seriesMaster" ||
      record.item.id === target.id
    )
      return refused("version_stale");
    const audience = audienceOf(target, record.item, raw);
    if (audience !== null) return audience;
    const recurrence = recurrenceFor(after.rule, after.start, deps.zones);
    const wanted = ruleOfRecurrence(recurrence);
    const range = isRecord(recurrence?.range) ? recurrence.range : null;
    const actual = recurrenceOf(raw)?.range;
    const { alarms, attendees: _attendees, organizer: _organizer, ...change } = after.change;
    const event = after.event;
    const carried =
      event === undefined
        ? {}
        : {
            summary: event.summary,
            description: event.description,
            location: event.location,
            private: event.private,
            busy: event.busy,
          };
    const matchesAlarm =
      alarms === undefined ||
      (alarms.length === 0
        ? raw.isReminderOn !== true
        : alarms.length === 1 && raw.isReminderOn === true && raw.reminderMinutesBeforeStart === alarms[0]);
    return wanted !== null &&
      range !== null &&
      actual !== undefined &&
      matchesAlarm &&
      range.startDate === actual.startDate &&
      range.recurrenceTimeZone === actual.recurrenceTimeZone &&
      alreadyHolds(
        { ...carried, ...change, start: after.start, end: after.end, rule: wanted },
        record.item.event,
        deps.zones,
      )
      ? record.item
      : refused("version_stale");
  }

  async function recoverContinuation(
    token: string,
    calendar: string,
    target: WriteTarget,
    after: SeriesContinuation,
    signal: AbortSignal,
  ): Promise<Upsert | Refusal> {
    const transactionId = transactionOf(after.key);
    if (transactionId === null) return refused("not_found");
    // Compare Graph's returned transactionId without repeating a create.
    const url = new URL(`${base.href}/me/calendars/${calendar}/events`);
    url.searchParams.set("$select", continuationFields);
    url.searchParams.set("$orderby", "createdDateTime desc");
    url.searchParams.set("$top", String(MAX_PAGE_LIMIT));
    return uniqueMatch(
      token,
      url.href,
      (raw) =>
        isRecord(raw) && raw.transactionId === transactionId ? continuationOf(raw, target, after) : null,
      signal,
    );
  }

  async function postContinuation(
    token: string,
    calendar: string,
    target: WriteTarget,
    after: SeriesContinuation,
    body: Json,
    signal: AbortSignal,
  ) {
    const transactionId = transactionOf(after.key);
    if (transactionId === null) return refused("not_found");
    const res = await send(
      token,
      "POST",
      `${base.href}/me/calendars/${calendar}/events`,
      { ...body, transactionId },
      signal,
    );
    if ("ok" in res) return res;
    if (res.status !== 201 && res.status !== 200) return refusalOf(res, "not_found");
    const raw = jsonOf(res.body);
    if (raw === null || raw.transactionId !== transactionId) return refused("unavailable");
    const item = continuationOf(raw, target, after);
    if ("ok" in item) return item;
    const id = segment(item.id);
    const pre = preconditionOf(raw, res.header("etag"));
    return id === null || pre === null
      ? refused("unavailable")
      : { id, pre, item, created: res.status === 201 };
  }

  function recoveredRollbackTag(live: Master, body: Json): MatchTag | null {
    const { raw } = live;
    if (
      raw.isOrganizer !== true ||
      raw.hasAttachments === true ||
      raw.isOnlineMeeting === true ||
      live.item.event.url !== null ||
      live.item.event.attendees.some(
        (attendee) => attendee.partstat !== null && attendee.partstat !== "NEEDS-ACTION",
      )
    )
      return null;
    const { start, end, recurrence, isAllDay, attendees } = body;
    if (
      !isRecord(start) ||
      !isRecord(end) ||
      start.timeZone !== raw.originalStartTimeZone ||
      end.timeZone !== raw.originalEndTimeZone ||
      isAllDay !== raw.isAllDay ||
      !submittedValuesMatch(recurrence, raw.recurrence) ||
      !submittedValuesMatch(attendees, raw.attendees) ||
      carriedFields.some((field) => !submittedValuesMatch(body[field], raw[field], true))
    )
      return null;
    return live.pre;
  }

  async function readLiveContinuation(
    token: string,
    id: string,
    providerId: string,
    target: WriteTarget,
    after: SeriesContinuation,
    signal: AbortSignal,
  ): Promise<Master | Refusal> {
    const live = await readMaster(token, id, { ...target, id: providerId }, signal, true);
    if ("ok" in live) return live.reason === "event_gone" ? refused("version_stale") : live;
    if (live.raw.transactionId !== transactionOf(after.key)) return refused("version_stale");
    const item = continuationOf(live.raw, target, after);
    return "ok" in item ? item : live;
  }

  async function rollBack(
    token: string,
    id: string,
    pre: MatchTag,
    after: SeriesContinuation,
    signal: AbortSignal,
  ): Promise<Refusal | null> {
    const result = await send(token, "DELETE", eventUrl(id), null, signal, pre);
    if ("ok" in result) {
      if (
        ["timeout", "connection_failed", "host_unresolved", "throttled", "unavailable", "unknown"].includes(
          result.reason,
        )
      )
        return result;
      if (result.reason === "unreadable" || result.reason === "too_large") return refused("unavailable");
      return null;
    }
    if (result.status >= 200 && result.status < 300) return rememberCreation(after, null);
    if (result.status === 408) return refused("timeout");
    if (result.status === 429 || result.status >= 500) return refusalOf(result, "event_gone");
    return null;
  }

  async function rememberCreation(after: SeriesContinuation, tag: string | null): Promise<Refusal | null> {
    try {
      await after.rememberCreatedVersion?.(tag);
      return null;
    } catch {
      return refused("unknown");
    }
  }

  async function retireSplitException(
    token: string,
    target: WriteTarget,
    after: SeriesContinuation,
    split: {
      readonly source: Master;
      readonly shortened: Upsert;
      readonly continuation: Upsert;
      readonly creationTag: string | undefined;
      readonly last: string;
      readonly late?: boolean;
    },
    signal: AbortSignal,
  ): Promise<readonly ChangeItem[] | Refusal> {
    const { exception } = target;
    if (!exception) return [split.shortened];
    const found = await readException(token, target, split.source, signal, true);
    const gone = { kind: "gone", id: exception.id } as const;
    if ("ok" in found) return found.reason === "event_gone" ? [split.shortened, gone] : found;
    if (split.late) return refused("version_stale");
    const child = segment(found.item.id);
    const oldId = segment(split.shortened.id);
    const newId = segment(split.continuation.id);
    if (
      child === null ||
      oldId === null ||
      newId === null ||
      split.creationTag === undefined ||
      !matchesException(found, target)
    )
      return refused("version_stale");

    // Graph normally removes the exception when it trims the recurrence. If it survives,
    // verify both sides of the split again and retire only the exact reviewed exception.
    const continuation = await readLiveContinuation(
      token,
      newId,
      split.continuation.id,
      target,
      after,
      signal,
    );
    if ("ok" in continuation) return continuation;
    if (continuation.pre.tag !== split.creationTag || hasSeriesChanges(continuation))
      return refused("version_stale");
    const original = await readMaster(token, oldId, target, signal);
    if ("ok" in original) return original;
    if (
      !holdsEnd(original.raw, split.last) ||
      (original.item.version !== split.shortened.version &&
        original.raw.changeKey !== split.shortened.version)
    )
      return refused("version_stale");
    const result = await send(token, "DELETE", eventUrl(child), null, signal, found.pre);
    if ("ok" in result) return result;
    if (result.status === 404 || result.status === 410 || (result.status >= 200 && result.status < 300))
      return [split.shortened, gone];
    return result.status === 412 ? refused("version_stale") : refusalOf(result, "event_gone");
  }

  function notesUnwritable(raw: Json, change: EventChange): boolean {
    return (
      change.description !== undefined &&
      isRecord(raw.body) &&
      String(raw.body.contentType).toLowerCase() === "html"
    );
  }

  function holdsEnd(raw: Json, last: string): boolean {
    const range = recurrenceOf(raw)?.range;
    return range?.type === "endDate" && range.endDate === last;
  }

  /** The old copy still covers every following day at its original time. */
  async function canRollBack(
    token: string,
    id: string,
    target: WriteTarget,
    before: Master,
    exact: boolean,
    signal: AbortSignal,
  ): Promise<boolean> {
    const current = await readMaster(token, id, target, signal, true);
    if ("ok" in current || !splitCanReplace(current, target)) return false;
    if (exact && (current.pre.tag !== before.pre.tag || current.raw.changeKey !== before.raw.changeKey))
      return false;
    return originalScheduleMatches(before, current);
  }

  function originalScheduleMatches(before: Master, current: Master): boolean {
    const original = before.item.event;
    const { start, end } = current.item.event;
    const rule = original.rules[0]?.rule;
    const oldRange = recurrenceOf(before.raw)?.range;
    const liveRange = recurrenceOf(current.raw)?.range;
    return (
      original.start !== null &&
      original.end !== null &&
      start !== null &&
      end !== null &&
      rule != null &&
      oldRange !== undefined &&
      liveRange !== undefined &&
      oldRange.startDate === liveRange.startDate &&
      oldRange.recurrenceTimeZone === liveRange.recurrenceTimeZone &&
      sameTime(original.start, start) &&
      sameTime(original.end, end) &&
      alreadyHolds({ rule }, current.item.event, deps.zones)
    );
  }

  function lateSourceMatches(before: Master, current: Master): boolean {
    return (
      current.pre.tag === before.pre.tag &&
      current.raw.changeKey === before.raw.changeKey &&
      originalScheduleMatches(before, current) &&
      exceptionsKeepSchedule(current)
    );
  }

  /** Leave the richer Graph value alone when its calendar boolean is already right. */
  function keepFlags(body: Json, event: Upsert["event"]): Json {
    if (!deps.fixes) return body;
    const patch = { ...body };
    if (body.showAs !== undefined && (body.showAs === "busy") === (event.transparency !== "TRANSPARENT"))
      delete patch.showAs;
    if (
      body.sensitivity !== undefined &&
      (body.sensitivity === "private") ===
        (event.classification === "PRIVATE" || event.classification === "CONFIDENTIAL")
    )
      delete patch.sensitivity;
    return patch;
  }

  async function patchOccurrence(
    token: string,
    target: WriteTarget,
    master: Master,
    day: Instance,
    change: EventChange,
    body: Json,
    signal: AbortSignal,
    subset = false,
  ): Promise<WriteAnswer> {
    if (notesUnwritable(day.raw, change)) return refused("field_unwritable");
    const id = segment(day.item.id);
    if (id === null) return refused("unreadable");
    const res = await send(token, "PATCH", eventUrl(id), keepFlags(body, day.item.event), signal, day.pre);
    if ("ok" in res) return res;
    if (stale(res.status)) return refused("version_stale");
    if (res.status !== 200) return refusalOf(res, "event_gone");
    const saved = instanceOf(jsonOf(res.body), target, master.series, subset);
    return saved !== null && !("ok" in saved) && saved.item.id === day.item.id
      ? wrote([saved.item])
      : refused("unavailable");
  }

  function resizeException(master: Master, day: Instance, end: EventTime): number | null {
    const from = master.item.event.end;
    const held = day.item.event;
    if (from === null || held.start === null || held.end === null) return null;
    const delta = momentOrUtc(end, deps.zones) - momentOrUtc(from, deps.zones);
    const adjusted = momentOrUtc(held.end, deps.zones) + delta;
    return adjusted > momentOrUtc(held.start, deps.zones) ? adjusted : null;
  }

  function exceptionPatch(day: Instance, change: EventChange, body: Json, endMs: number | undefined) {
    if (change.end === undefined) return endMs === undefined ? { change, body } : null;
    const { start, end } = day.item.event;
    if (start === null || end === null || endMs === undefined || endMs <= momentOrUtc(start, deps.zones))
      return null;
    const resized = clockOf(end, endMs, deps.zones);
    const value = resized === null ? null : timeJson(resized);
    if (resized === null || value === null) return null;
    const { start: _changeStart, ...fields } = change;
    const { start: _bodyStart, isAllDay: _allDay, ...providerFields } = body;
    return { change: { ...fields, end: resized }, body: { ...providerFields, end: value } };
  }

  function masterReceiptMatches(
    master: Master,
    target: WriteTarget,
    change: EventChange,
    version: string,
  ): boolean {
    return (
      master.pre.tag === version &&
      exceptionAudience(master.raw, target.audience) &&
      alreadyHolds(change, master.item.event, deps.zones)
    );
  }

  async function finishMasterException(
    token: string,
    id: string,
    target: WriteTarget,
    master: Master,
    change: EventChange,
    body: Json,
    receipt: NonNullable<WriteTarget["masterReceipt"]>,
    signal: AbortSignal,
    first?: Upsert,
  ): Promise<WriteAnswer> {
    const exception = target.exception;
    if (!exception || (first === undefined && !masterReceiptMatches(master, target, change, receipt.version)))
      return refused("version_stale");

    // Graph may already have propagated the master change. A read is enough when it has.
    const done = first ? wrote : answered;
    const day = await readException(token, target, master, signal, true);
    if ("ok" in day) return day;
    const patch = exceptionPatch(day, change, body, receipt.exceptionEndMs);
    if (patch === null) return refused("version_stale");
    if (alreadyHolds(patch.change, day.item.event, deps.zones)) return done([first ?? master.item, day.item]);
    if (!matchesException(day, target) && receipt.exceptionSnapshot !== exceptionSnapshotOf(day, patch.body))
      return refused("version_stale");

    const current = await readMaster(token, id, target, signal, true);
    if ("ok" in current) return current;
    if (!masterReceiptMatches(current, target, change, receipt.version) || !selectedStillListed(current, day))
      return refused("version_stale");
    const selected = { ...target, occurrence: exception.occurrence };
    const saved = await patchOccurrence(token, selected, master, day, patch.change, patch.body, signal, true);
    return saved.ok ? done([current.item, ...saved.items]) : saved;
  }

  async function changeMaster(
    token: string,
    id: string,
    target: WriteTarget,
    master: Master,
    change: EventChange,
    body: Json,
    signal: AbortSignal,
  ): Promise<WriteAnswer> {
    if (!exceptionAudience(master.raw, target.audience)) return refused("version_stale");
    const priorStart = master.item.event.start;
    const reschedules =
      change.start !== undefined && (priorStart === null || !sameTime(priorStart, change.start));
    const reshapes = change.rule !== undefined || reschedules;
    if (reshapes && hasSeriesChanges(master)) return refused("repeat_unsupported");
    if (notesUnwritable(master.raw, change)) return refused("field_unwritable");
    let exceptionEndMs: number | undefined;
    let exceptionSnapshot: string | undefined;
    if (target.exception) {
      const selected = await readException(token, target, master, signal, true);
      if ("ok" in selected) return selected;
      if (!matchesException(selected, target)) return refused("version_stale");
      if (notesUnwritable(selected.raw, change)) return refused("field_unwritable");
      if (change.end !== undefined) {
        const resized = resizeException(master, selected, change.end);
        if (resized === null || exceptionPatch(selected, change, body, resized) === null)
          return refused("field_unwritable");
        exceptionEndMs = resized;
        delete body.start;
        delete body.isAllDay;
      }
      exceptionSnapshot = exceptionSnapshotOf(selected, body);
      const current = await readMaster(token, id, target, signal, true);
      if ("ok" in current) return current;
      if (
        current.pre.tag !== master.pre.tag ||
        current.raw.changeKey !== master.raw.changeKey ||
        !selectedStillListed(current, selected) ||
        !exceptionAudience(current.raw, target.audience)
      )
        return refused("version_stale");
    }
    const rule = change.rule === undefined ? master.item.event.rules[0]?.rule : change.rule;
    if (change.rule === null) body.recurrence = null;
    else if (reshapes) {
      const start = change.start ?? master.item.event.start;
      const next = rule && start !== null && recurrenceFor(rule, start, deps.zones);
      if (!next) return refused("repeat_unsupported");
      body.recurrence = next;
    }
    const res = await send(
      token,
      "PATCH",
      eventUrl(id),
      keepFlags(body, master.item.event),
      signal,
      master.pre,
    );
    if ("ok" in res) return res;
    if (stale(res.status)) return refused("version_stale");
    if (res.status !== 200) return refusalOf(res, "event_gone");
    const saved = itemOf(res);
    if (saved?.item?.kind !== "upsert" || saved.item.id !== target.id) return refused("unavailable");
    if (!reshapes && !submittedValuesMatch(master.raw.recurrence, saved.raw.recurrence))
      return refused("version_stale");
    // Compare Graph's submitted pattern directly. Its read representation can express the same rule differently.
    if (reshapes && !submittedValuesMatch(body.recurrence, saved.raw.recurrence))
      return refused("version_stale");
    if (!alreadyHolds({ ...change, rule: undefined }, saved.item.event, deps.zones))
      return refused("version_stale");
    if (!target.exception) return wrote([saved.item]);

    const pre = preconditionOf(saved.raw, res.header("etag"));
    if (pre === null) return refused("version_stale");
    const receipt = {
      version: pre.tag,
      ...(exceptionEndMs !== undefined && { exceptionEndMs }),
      ...(exceptionSnapshot !== undefined && { exceptionSnapshot }),
    };
    try {
      await target.rememberMasterReceipt?.(receipt);
    } catch {
      return refused("unknown");
    }
    return finishMasterException(token, id, target, master, change, body, receipt, signal, saved.item);
  }

  async function changeRecurring(
    token: string,
    id: string,
    target: WriteTarget,
    change: EventChange,
    body: Json,
    signal: AbortSignal,
  ): Promise<WriteAnswer> {
    if (!onlyConfirmedGuests(target.audience, change))
      return refused(
        deps.fixes && !offers.has("guests_on_series") ? refusalFor("guests_on_series") : "version_stale",
      );
    const whole = target.occurrence === null;
    const checkMasterAudience = whole || target.exception === undefined;
    const master = await readMaster(token, id, target, signal, whole, checkMasterAudience);
    if ("ok" in master) return master;
    if (whole && target.masterReceipt)
      return finishMasterException(token, id, target, master, change, body, target.masterReceipt, signal);
    const masterMatches = master.item.version === target.version || master.raw.changeKey === target.version;
    if (!masterMatches && whole) return refused("version_stale");
    if (whole) return changeMaster(token, id, target, master, change, body, signal);
    if (change.rule !== undefined) return refused("repeat_unsupported");
    const day = target.exception
      ? await readException(token, target, master, signal)
      : await readInstance(token, id, target, master.series, signal);
    if ("ok" in day) return day;
    const reviewed = target.exception ? matchesException(day, target) : !day.isException;
    if (!masterMatches || !reviewed) {
      // The exact same child may already hold the requested change after an unanswered write.
      return day.isException && alreadyHolds(change, day.item.event, deps.zones)
        ? answered([day.item])
        : refused("version_stale");
    }
    const current = await readMaster(token, id, target, signal, false, checkMasterAudience);
    if ("ok" in current) return current;
    if (current.item.version !== master.item.version) return refused("version_stale");
    return patchOccurrence(token, target, master, day, change, body, signal);
  }

  /** Where a write's version is no tag, or a change touches notes: the event read once, compared, and its tag. */
  async function standing(
    token: string,
    id: string,
    target: WriteTarget,
    change: EventChange,
    signal: AbortSignal,
    url = eventUrl(id),
  ): Promise<(MatchTag & { item?: Upsert }) | WriteAnswer> {
    const notes = change.description !== undefined;
    const flags = deps.fixes && (change.private !== undefined || change.busy !== undefined);
    if (!target.sharedCopy && !target.audience && sendableTag(target.version) && !notes && !flags)
      return { kind: "unchanged", tag: target.version };
    const now = await send(token, "GET", url, null, signal);
    if ("ok" in now) return now;
    if (now.status !== 200) return refusalOf(now, "event_gone");
    const held = itemOf(now);
    if (held === null || held.item === null || held.item.kind !== "upsert") return refused("version_unknown");
    if (held.item.version !== target.version && !(deps.fixes && held.raw.changeKey === target.version)) {
      // An earlier attempt of this very change may have landed and its answer been lost: an event that
      // already holds the change is done, and nothing is sent again.
      if (!deps.fixes || !(notes || flags) || target.sharedCopy || target.audience)
        return refused("version_stale");
      if (notes) return afterStale(token, "", target.id, change, signal, url);
      return alreadyHolds(change, held.item.event, deps.zones)
        ? answered([held.item])
        : refused("version_stale");
    }
    if (
      target.sharedCopy &&
      (held.item.audienceIncomplete ||
        held.raw.type !== "singleInstance" ||
        !Array.isArray(held.raw.attendees) ||
        (target.audience ? !held.item.calendarOrganizer : held.raw.attendees.length))
    )
      return refused("read_only");
    if (target.audience) {
      if (held.item.audienceIncomplete || !sameAudience(target.audience, held.item.event))
        return refused("version_stale");
    }
    const tag = typeof held.raw["@odata.etag"] === "string" ? held.raw["@odata.etag"] : "";
    if (notes && deps.fixes) {
      // The body is replaced whole and as text: only where that loses nothing, and only where the notes
      // the store holds are the whole of it (a store that read markup holds a preview of 255 characters).
      if (!bodyReplaceable(held.raw) || target.storedNotes === undefined) return refused("field_unwritable");
      const text = await readAsText(token, url, signal);
      if ("ok" in text) return text;
      if (text.raw["@odata.etag"] !== tag) return refused("version_stale");
      if (text.notes === undefined || !sameNotes(text.notes, target.storedNotes))
        return refused("field_unwritable");
    } else if (notes && isRecord(held.raw.body) && String(held.raw.body.contentType).toLowerCase() === "html")
      return refused("field_unwritable");
    return sendableTag(tag)
      ? { kind: "unchanged", tag, ...(flags && { item: held.item }) }
      : refused("version_unknown");
  }

  /**
   * The event with its body asked for as text. `notes` is that text where Graph answered in text and
   * the event keeps all of it, `null` for an empty one; `undefined` where the answer is markup still
   * or the text is longer than an event's notes may be: there is then no whole text to compare or keep.
   */
  async function readAsText(
    token: string,
    url: string,
    signal: AbortSignal,
  ): Promise<
    { readonly item: Upsert; readonly raw: Json; readonly notes: string | null | undefined } | Refusal
  > {
    const res = await send(token, "GET", url, null, signal, undefined, {
      prefer: 'outlook.body-content-type="text"',
    });
    if ("ok" in res) return res;
    if (res.status !== 200) return refusalOf(res, "event_gone");
    const raw = jsonOf(res.body);
    if (raw === null) return refused("unreadable");
    const one = recordOf(previewWhereTooLong(raw), deps.zones, deps.clock.now());
    if (one.kind !== "item" || one.item.kind !== "upsert") return refused("version_unknown");
    const body = isRecord(raw.body) ? raw.body : null;
    const text =
      body !== null && body.contentType === "text" && typeof body.content === "string" ? body.content : null;
    const notes = one.item.event.description;
    return { item: one.item, raw, notes: text !== null && (notes ?? "") === text ? notes : undefined };
  }

  async function afterStale(
    token: string,
    id: string,
    targetId: string,
    change: EventChange | null,
    signal: AbortSignal,
    url = eventUrl(id),
  ): Promise<WriteAnswer> {
    if (deps.fixes && change !== null && change.description !== undefined) {
      // Notes are compared as text, the way they were written: in markup they would never be found.
      const text = await readAsText(token, url, signal);
      if ("ok" in text) return text;
      const { description, ...rest } = change;
      return text.notes !== undefined &&
        sameNotes(text.notes, description) &&
        alreadyHolds(rest, text.item.event, deps.zones)
        ? answered([text.item])
        : refused("version_stale");
    }
    const now = await send(token, "GET", url, null, signal);
    if ("ok" in now) return now;
    if (now.status === 404 || now.status === 410)
      return change === null ? answered([{ kind: "gone", id: targetId }]) : refused("event_gone");
    if (now.status !== 200 || change === null) return refused("version_stale");
    const held = itemOf(now);
    return held !== null &&
      held.item !== null &&
      held.item.kind === "upsert" &&
      alreadyHolds(change, held.item.event, deps.zones)
      ? answered([held.item])
      : refused("version_stale");
  }

  function findCopy<Empty = never>(
    token: string,
    calendar: string,
    transactionId: string,
    signal: AbortSignal,
    scan?: { empty: Empty },
  ) {
    const url = new URL(`${base.href}/me/calendars/${calendar}/events`);
    url.searchParams.set("$select", continuationFields);
    url.searchParams.set("$orderby", "createdDateTime desc");
    url.searchParams.set("$top", String(MAX_PAGE_LIMIT));
    return uniqueMatch(
      token,
      url.href,
      (raw) => {
        if (
          scan &&
          (!isRecord(raw) ||
            typeof raw.id !== "string" ||
            !raw.id ||
            (raw.transactionId != null && typeof raw.transactionId !== "string"))
        )
          return refused("unreadable");
        if (!isRecord(raw) || raw.transactionId !== transactionId) return null;
        const record = recordOf(raw, deps.zones, deps.clock.now());
        return record.kind === "item" && record.item.kind === "upsert" ? record.item : refused("unreadable");
      },
      signal,
      undefined,
      scan,
    );
  }

  const answerInvitation: CalendarWriter["answer"] = async (c, _cal, target, req, signal) => {
    if (req.observeReply && req.dispatch?.phase === "ready") return refused("unreadable");
    if (target.occurrence !== null && !target.recurringSeries) return refused("repeat_unsupported");
    const id = segment(target.id);
    if (id === null) return refused("not_found");
    const signedIn = await bearerOf(c, signal);
    if (!signedIn.ok) return signedIn;
    const { token } = signedIn;
    if (target.occurrence === null && req.dispatch && req.dispatch.phase !== "ready")
      return confirmAnswer(token, target, req.dispatch, null, req.reply, signal, req.observeReply);
    if (target.occurrence === null && req.observeReply)
      return confirmAnswer(
        token,
        target,
        { phase: "sending", id: target.id, source: target.id },
        null,
        req.reply,
        signal,
        true,
      );
    const now = await read(token, id, signal);
    if ("ok" in now) return now;
    if (now.status !== 200) return refusalOf(now, "event_gone");
    const held = itemOf(now);
    if (target.occurrence !== null) return answerInstance(token, id, held?.raw, target, req, signal);
    if (!held?.item || held.item.kind !== "upsert") return refused("unreadable");
    if (held.item.id !== target.id) return refused("version_stale");
    if (held.raw.isCancelled === true) return refused("version_stale");
    if (held.item.selfResponse === req.reply) return answered([held.item]);
    if (!matchesAnswerVersion(target.version, held.item, held.raw) && !target.sameInvitation?.(held.item))
      return refused("version_stale");
    const sent = await sendAnswer(token, target.id, target.id, req, signal);
    return "ok" in sent ? sent : confirmAnswer(token, target, sent, null, req.reply, signal);
  };

  return {
    provider: "microsoft",

    async findMoveCopy(c, cal, key, signal) {
      const calendar = segment(cal.id);
      const transactionId = transactionOf(key);
      if (calendar === null || transactionId === null) return refused("not_found");
      const signedIn = await bearerOf(c, signal);
      if (!signedIn.ok) return signedIn;
      const found = await findCopy(signedIn.token, calendar, transactionId, signal);
      return "ok" in found ? found : answered([found]);
    },

    async readForMove(c, cal, id, signal) {
      const calendar = segment(cal.id);
      const event = segment(id);
      if (!calendar || !event) return refused("not_found");
      const signedIn = await bearerOf(c, signal);
      if (!signedIn.ok) return signedIn;
      const response = await send(
        signedIn.token,
        "GET",
        `${base.href}/me/calendars/${calendar}/events/${event}?$expand=extensions,attachments($select=id)`,
        null,
        signal,
        undefined,
        { prefer: 'outlook.body-content-type="text"' },
      );
      if ("ok" in response) return response;
      if (response.status === 404 || response.status === 410) return answered([{ kind: "gone", id }]);
      if (response.status !== 200) return refusalOf(response, "event_gone");
      const held = itemOf(response);
      if (held?.item?.kind !== "upsert" || held.item.id !== id) return refused("unreadable");
      if (!portableMicrosoft(held.raw)) return answered([held.item]);
      if (held.raw.type === "seriesMaster") {
        const master = await readMaster(
          signedIn.token,
          event,
          {
            id,
            version: held.item.version,
            text: null,
            occurrence: null,
          },
          signal,
          true,
          false,
        );
        if ("ok" in master) return master;
        if (
          master.item.version !== held.item.version ||
          !Array.isArray(master.raw.exceptionOccurrences) ||
          master.raw.exceptionOccurrences.length ||
          master.raw["exceptionOccurrences@odata.nextLink"] !== undefined ||
          !Array.isArray(master.raw.cancelledOccurrences) ||
          master.raw.cancelledOccurrences.length
        )
          return refused("repeat_unsupported");
      }
      return answered([{ ...held.item, portableCopy: true }]);
    },

    async create(
      c: Connection,
      cal: CalendarRef,
      req: { readonly key: WriteKey; readonly event: EventDraft; readonly recover?: boolean },
      signal: AbortSignal,
    ): Promise<WriteAnswer> {
      const calendar = segment(cal.id);
      const transactionId = transactionOf(req.key);
      if (calendar === null || transactionId === null) return refused("not_found");
      const { rule, ...fields } = req.event;
      const recurrence = rule === null ? null : recurrenceFor(rule, fields.start, deps.zones);
      if (rule !== null && recurrence === null) return refused("repeat_unsupported");
      const body = bodyOf(fields);
      if (typeof body === "string") return refused(body);
      if (recurrence !== null) body.recurrence = recurrence;
      const signedIn = await bearerOf(c, signal);
      if (!signedIn.ok) return signedIn;
      if (req.recover) {
        const found = await findCopy(
          signedIn.token,
          calendar,
          transactionId,
          signal,
          deps.fixes ? { empty: null } : undefined,
        );
        if (found !== null) {
          if (!("ok" in found)) return answered([found]);
          if (deps.fixes || found.reason !== "version_stale") return found;
        }
      }
      const res = await send(
        signedIn.token,
        "POST",
        `${base.href}/me/calendars/${calendar}/events`,
        { ...body, transactionId },
        signal,
      );
      if ("ok" in res) return res;
      if (res.status !== 201 && res.status !== 200) return refusalOf(res, "not_found");
      const held = itemOf(res);
      return held === null ? refused("unreadable") : wrote(held.item === null ? [] : [held.item]);
    },

    async change(c, cal, target, change, signal) {
      if (target.sharedCopy && (target.recurringSeries || target.occurrence || !ordinarySharedChange(change)))
        return refused("read_only");
      if (!target.recurringSeries && target.occurrence !== null) return refused("repeat_unsupported");
      const id = segment(target.id);
      if (id === null) return refused("not_found");
      const { rule: _rule, ...fields } = change;
      const body = bodyOf(
        target.recurringSeries ? fields : change,
        deps.fixes ? target.originalZone : undefined,
      );
      if (typeof body === "string") return refused(body);
      const signedIn = await bearerOf(c, signal);
      if (!signedIn.ok) return signedIn;
      if (target.recurringSeries) return changeRecurring(signedIn.token, id, target, change, body, signal);
      const calendar = target.sharedCopy ? segment(cal.id) : null;
      if (target.sharedCopy && calendar === null) return refused("not_found");
      const url = calendar === null ? eventUrl(id) : `${base.href}/me/calendars/${calendar}/events/${id}`;
      const pre = await standing(signedIn.token, id, target, change, signal, url);
      if ("ok" in pre) return pre;
      const patch = pre.item ? keepFlags(body, pre.item.event) : body;
      if (pre.item && !Object.keys(patch).length) return answered([pre.item]);
      const res = await send(signedIn.token, "PATCH", url, patch, signal, {
        kind: "unchanged",
        tag: pre.tag,
      });
      if ("ok" in res) return res;
      if (stale(res.status)) return afterStale(signedIn.token, id, target.id, change, signal, url);
      if (res.status !== 200) return refusalOf(res, "event_gone");
      if (deps.fixes && change.description !== undefined) {
        // Graph does not say what format a PATCH answers the body in, and markup would be kept as a
        // preview: the notes that are kept are read back as text. Where that fails the write is not
        // repeated: the next attempt finds the event holding it.
        const back = await readAsText(signedIn.token, url, signal);
        if ("ok" in back) return back;
        return back.notes === undefined ? refused("unavailable") : wrote([back.item]);
      }
      const held = itemOf(res);
      return held === null ? refused("unreadable") : wrote(held.item === null ? [] : [held.item]);
    },

    async remove(c, _cal, target, signal) {
      // Never let an occurrence without its series context fall through to a whole-event deletion.
      if (target.occurrence !== null && !target.recurringSeries) return refused("repeat_unsupported");
      let id = segment(target.id);
      if (id === null) return refused("not_found");
      const signedIn = await bearerOf(c, signal);
      if (!signedIn.ok) return signedIn;
      if (target.seriesCancellation && target.occurrence === null)
        return cancelChangedSeries(signedIn.token, id, target, signal);
      const reviewedDay = target.occurrence !== null && target.exception !== undefined;
      const master = target.recurringSeries
        ? await readMaster(signedIn.token, id, target, signal, true, !reviewedDay)
        : null;
      // A removal can change the master tag. Only the missing-child read
      // below may settle that case without the reviewed master version.
      const unlistedDay =
        reviewedDay &&
        master &&
        !("ok" in master) &&
        Array.isArray(master.raw.exceptionOccurrences) &&
        master.raw.exceptionOccurrences.every(
          (raw: unknown) => isRecord(raw) && typeof raw.id === "string" && raw.id !== target.exception?.id,
        );
      if (
        master &&
        !("ok" in master) &&
        ((!unlistedDay && master.item.version !== target.version) ||
          !Array.isArray(master.raw.exceptionOccurrences) ||
          (target.occurrence === null && master.raw.exceptionOccurrences.length > 0))
      )
        return refused("version_stale");
      let pre =
        master === null
          ? await standing(signedIn.token, id, target, {}, signal)
          : "ok" in master
            ? master
            : master.pre;
      let result: ChangeItem = { kind: "gone", id: target.id };
      const cancel =
        offers.has("cancel_message") &&
        target.cancellationMessage !== undefined &&
        !!target.audience?.guests.length;
      if (cancel && master && !("ok" in master) && master.raw.isOrganizer !== true)
        return refused("read_only");
      if (master && !("ok" in master) && target.occurrence !== null) {
        const day = reviewedDay
          ? await readException(signedIn.token, target, master, signal)
          : await readInstance(signedIn.token, id, target, master.series, signal);
        if (unlistedDay && "ok" in day && day.reason === "event_gone" && master.item.event.uid)
          return answered([
            { kind: "cancelled_occurrence", uid: master.item.event.uid, originalStart: target.occurrence },
          ]);
        if (master.item.version !== target.version) return refused("version_stale");
        if ("ok" in day) return day;
        const originalStart = day.item.event.recurrenceId;
        const uid = master.item.event.uid;
        id = segment(day.item.id);
        if (
          reviewedDay
            ? !matchesException(day, target) ||
              !selectedStillListed(master, day) ||
              !sameOrganizer(day.item, master.item)
            : day.isException
        )
          return refused("version_stale");
        if (!uid || !originalStart || !id) return refused("version_stale");
        if (cancel && day.raw.isOrganizer !== true) return refused("read_only");
        pre = day.pre;
        result = { kind: "cancelled_occurrence", uid, originalStart };
      }
      if ("ok" in pre)
        return !pre.ok && pre.reason === "event_gone" && target.occurrence === null
          ? answered([result])
          : pre;
      const res = cancel
        ? await send(
            signedIn.token,
            "POST",
            eventUrl(id) + "/cancel",
            { comment: target.cancellationMessage },
            signal,
            pre,
          )
        : await send(signedIn.token, "DELETE", eventUrl(id), null, signal, pre);
      if ("ok" in res) return res;
      if (res.status === 204 || res.status === 200 || (cancel && res.status === 202)) return wrote([result]);
      if (res.status === 404 || res.status === 410) return answered([result]);
      if (stale(res.status) && target.occurrence !== null) return refused("version_stale");
      if (stale(res.status)) return afterStale(signedIn.token, id, target.id, null, signal);
      return refusalOf(res, "event_gone");
    },

    async answer(c, cal, target, req, signal) {
      const result = await answerInvitation(c, cal, target, req, signal);
      // Graph can take time to show a reply. Only classify a later check of an acknowledged POST.
      if (!req.observeReply || req.dispatch?.phase !== "accepted") return result;
      if (result.ok) return result.answerPending ? refused("answer_not_kept") : result;
      if (result.reason === "throttled" || result.retryAfterMs !== null) return result;
      return refused("answer_unverified");
    },

    async endSeries(c, cal, target, req, signal) {
      if (req.deleteFollowing) {
        if (!target.recurringSeries || target.occurrence === null || req.then !== null)
          return refused("repeat_unsupported");
        const id = segment(target.id);
        const calendar = segment(cal.id);
        if (id === null || calendar === null) return refused("not_found");
        const signedIn = await bearerOf(c, signal);
        if (!signedIn.ok) return signedIn;
        const { token } = signedIn;
        const master = await readMaster(token, id, target, signal, true);
        if ("ok" in master) return master;
        const last = splitDate(master, target);
        const recurrence = recurrenceOf(master.raw);
        if (last === null || recurrence === null || typeof recurrence.range.startDate !== "string")
          return refused("repeat_unsupported");
        if (last < recurrence.range.startDate) {
          if (req.late) return refused("version_stale");
          return this.remove(c, cal, { ...target, occurrence: null }, signal);
        }
        if (!splitCanReplace(master, target) || !exceptionAudience(master.raw, target.audience))
          return refused("version_stale");
        if (holdsEnd(master.raw, last))
          return req.mayBeDone ? answered([master.item]) : refused("version_stale");
        if (req.late || master.item.version !== target.version) return refused("version_stale");
        const first = master.item.event.start;
        const rule = master.item.event.rules[0]?.rule;
        const pattern =
          first !== null &&
          rule &&
          recurrenceFor({ ...rule, count: null, until: null }, first, deps.zones)?.pattern;
        if (!pattern) return refused("repeat_unsupported");
        const reviewed = target.exception ? await readException(token, target, master, signal, true) : null;
        if (reviewed !== null && "ok" in reviewed) return reviewed;
        if (reviewed && !matchesException(reviewed, target)) return refused("version_stale");
        const recurrenceTimeZone = filled(recurrence.range.recurrenceTimeZone);
        const range = {
          type: "endDate",
          startDate: recurrence.range.startDate,
          endDate: last,
          ...(recurrenceTimeZone !== undefined && { recurrenceTimeZone }),
        };
        const res = await send(
          token,
          "PATCH",
          eventUrl(id),
          { recurrence: { pattern, range } },
          signal,
          master.pre,
        );
        if ("ok" in res) return res;
        if (stale(res.status)) return refused("version_stale");
        if (res.status !== 200) return refusalOf(res, "event_gone");
        const saved = itemOf(res);
        if (saved?.item?.kind !== "upsert" || saved.item.id !== target.id || !holdsEnd(saved.raw, last))
          return refused("unavailable");
        if (reviewed === null) return wrote([saved.item]);
        const child = segment(reviewed.item.id);
        if (child === null) return refused("version_stale");
        const removed = await send(token, "DELETE", eventUrl(child), null, signal, reviewed.pre);
        if ("ok" in removed) return removed;
        if (
          removed.status === 404 ||
          removed.status === 410 ||
          (removed.status >= 200 && removed.status < 300)
        )
          return wrote([saved.item, { kind: "gone", id: reviewed.item.id }]);
        return stale(removed.status) ? refused("version_stale") : refusalOf(removed, "event_gone");
      }
      if (!target.recurringSeries || req.then === null || target.occurrence === null)
        return refused("repeat_unsupported");
      const id = segment(target.id);
      const calendar = segment(cal.id);
      if (id === null || calendar === null) return refused("not_found");
      const signedIn = await bearerOf(c, signal);
      if (!signedIn.ok) return signedIn;
      const { token } = signedIn;
      const master = await readMaster(token, id, target, signal, true);
      if ("ok" in master) return master;
      const last = splitDate(master, target);
      const recurrence = recurrenceOf(master.raw);
      if (
        last === null ||
        recurrence === null ||
        typeof recurrence.range.startDate !== "string" ||
        last < recurrence.range.startDate
      )
        return refused("repeat_unsupported");
      const after = req.then;
      const savedTag = after.createdVersion;
      if (savedTag !== undefined && !sendableTag(savedTag)) return refused("version_unknown");
      const recoverEnd = async (live: Master): Promise<WriteAnswer> => {
        if (!req.mayBeDone || !holdsEnd(live.raw, last)) return refused("version_stale");
        const existing = await recoverContinuation(token, calendar, target, after, signal);
        if ("ok" in existing) return existing;
        if (savedTag !== undefined && existing.version !== savedTag) return refused("version_stale");
        const finished = await retireSplitException(
          token,
          target,
          after,
          {
            source: live,
            shortened: live.item,
            continuation: existing,
            creationTag: savedTag,
            last,
            late: req.late,
          },
          signal,
        );
        return "ok" in finished ? finished : answered(finished);
      };
      if (master.item.version !== target.version && master.raw.changeKey !== target.version)
        return recoverEnd(master);
      if (req.late || holdsEnd(master.raw, last)) return refused("version_stale");
      if (!splitCanReplace(master, target)) {
        if (!req.mayBeDone) return refused("repeat_unsupported");
        if (savedTag === undefined || !exceptionsKeepSchedule(master)) return refused("version_stale");
        // A previously queued cleanup can finish without creating a new copy or touching the original.
        const existing = await recoverContinuation(token, calendar, target, after, signal);
        if ("ok" in existing) return existing;
        const existingId = segment(existing.id);
        const draft = continuationBody(master, target, after);
        if (existingId === null || "ok" in draft) return refused("version_stale");
        const live = await readLiveContinuation(token, existingId, existing.id, target, after, signal);
        if ("ok" in live) return live;
        if (live.pre.tag !== savedTag || hasSeriesChanges(live)) return refused("version_stale");
        const tag = recoveredRollbackTag(live, draft.body);
        if (tag === null) return refused("version_stale");
        const original = await readMaster(token, id, target, signal, true);
        if ("ok" in original) return original;
        if (!lateSourceMatches(master, original)) return refused("version_stale");
        return (await rollBack(token, existingId, tag, after, signal)) ?? refused("version_stale");
      }
      if (!exceptionAudience(master.raw, target.audience)) return refused("version_stale");
      const first = master.item.event.start;
      const rule = master.item.event.rules[0]?.rule;
      const pattern =
        first !== null &&
        rule &&
        recurrenceFor({ ...rule, count: null, until: null }, first, deps.zones)?.pattern;
      if (!pattern) return refused("repeat_unsupported");
      const day = target.exception
        ? await readException(token, target, master, signal, true)
        : await readInstance(token, id, target, master.series, signal);
      if ("ok" in day) return day;
      if (target.exception ? !matchesException(day, target) : day.isException)
        return refused("version_stale");
      const continuation = continuationBody(master, target, after);
      if ("ok" in continuation) return continuation;
      const current = await readMaster(token, id, target, signal, true);
      if ("ok" in current) return current;
      if (
        current.pre.tag !== master.pre.tag ||
        !splitCanReplace(current, target) ||
        !exceptionAudience(current.raw, target.audience)
      )
        return refused("version_stale");
      const made =
        savedTag !== undefined
          ? await recoverContinuation(token, calendar, target, after, signal)
          : await postContinuation(token, calendar, target, after, continuation.body, signal);
      if ("ok" in made) return made;
      const item = "item" in made ? made.item : made;
      const continuationId = segment(item.id);
      if (continuationId === null) return refused("version_unknown");
      const fresh = "created" in made && made.created && !req.mayBeDone;
      const creationTag = fresh ? made.pre.tag : savedTag;
      if (fresh) {
        const failure = await rememberCreation(after, made.pre.tag);
        if (failure !== null) return failure;
      }
      const live = await readLiveContinuation(token, continuationId, item.id, target, after, signal);
      if ("ok" in live) return live;
      if (hasSeriesChanges(live) || (creationTag !== undefined && live.pre.tag !== creationTag))
        return refused("version_stale");
      const cleanContinuation = async (lateException: boolean): Promise<Refusal | null> => {
        if (creationTag === undefined) return null;
        const copy = await readLiveContinuation(token, continuationId, item.id, target, after, signal);
        if ("ok" in copy || copy.pre.tag !== creationTag || hasSeriesChanges(copy)) return null;
        const tag = fresh
          ? copy.raw.changeKey === live.raw.changeKey
            ? copy.pre
            : null
          : recoveredRollbackTag(copy, continuation.body);
        if (tag === null) return null;
        if (lateException) {
          const original = await readMaster(token, id, target, signal, true);
          if ("ok" in original || !lateSourceMatches(master, original)) return null;
        } else if (!(await canRollBack(token, id, target, master, !fresh, signal))) return null;
        return rollBack(token, continuationId, tag, after, signal);
      };
      const beforeTrim = await readMaster(token, id, target, signal, true);
      if ("ok" in beforeTrim) return beforeTrim;
      if (beforeTrim.pre.tag !== master.pre.tag || beforeTrim.raw.changeKey !== master.raw.changeKey)
        return recoverEnd(beforeTrim);
      if (!splitCanReplace(beforeTrim, target) || !exceptionAudience(beforeTrim.raw, target.audience)) {
        const retry = await cleanContinuation(true);
        if (retry !== null) return retry;
        return refused("version_stale");
      }
      const recurrenceTimeZone = filled(recurrence.range.recurrenceTimeZone);
      const range = {
        type: "endDate",
        startDate: recurrence.range.startDate,
        endDate: last,
        ...(recurrenceTimeZone !== undefined && { recurrenceTimeZone }),
      };
      const res = await send(
        token,
        "PATCH",
        eventUrl(id),
        { recurrence: { pattern, range } },
        signal,
        master.pre,
      );
      if ("ok" in res) return res;
      if (res.status === 200) {
        const saved = itemOf(res);
        if (saved?.item?.kind !== "upsert" || saved.item.id !== target.id || !holdsEnd(saved.raw, last))
          return refused("unavailable");
        const finished = await retireSplitException(
          token,
          target,
          after,
          {
            source: master,
            shortened: saved.item,
            continuation: item,
            creationTag,
            last,
          },
          signal,
        );
        return "ok" in finished ? finished : wrote(finished);
      }
      if (stale(res.status) && req.mayBeDone) {
        const live = await readMaster(token, id, target, signal);
        if (!("ok" in live) && live.item.version !== master.item.version && holdsEnd(live.raw, last))
          return recoverEnd(live);
      }
      if (definitelyRefused(res.status)) {
        const retry = await cleanContinuation(false);
        if (retry !== null) return retry;
      }
      return stale(res.status) ? refused("version_stale") : refusalOf(res, "event_gone");
    },

    async continueSeries(c, cal, req, signal) {
      const { from } = req;
      if (!from.recurringSeries || from.occurrence === null) return refused("repeat_unsupported");
      if (!req.requireExisting) return refused("version_stale");
      const id = segment(from.id);
      const calendar = segment(cal.id);
      if (id === null || calendar === null) return refused("not_found");
      const signedIn = await bearerOf(c, signal);
      if (!signedIn.ok) return signedIn;
      const { token } = signedIn;
      const master = await readMaster(token, id, from, signal);
      if ("ok" in master) return master;
      const last = splitDate(master, from);
      if (last === null || !holdsEnd(master.raw, last)) return refused("version_stale");
      const existing = await recoverContinuation(token, calendar, from, req, signal);
      if ("ok" in existing) return existing;
      return req.createdVersion === undefined || existing.version === req.createdVersion
        ? answered([existing])
        : refused("version_stale");
    },

    moveEvent: null,
  };
}
