// In-memory Graph double. The command-line wrapper owns seed files and process state.
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import initial from "./ms-seed.json" with { type: "json" };

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WINDOWS_ZONES = {
  UTC: "UTC",
  "W. Europe Standard Time": "Europe/Zurich",
  "Central Europe Standard Time": "Europe/Budapest",
  "GMT Standard Time": "Europe/London",
  "Pacific Standard Time": "America/Los_Angeles",
  "Eastern Standard Time": "America/New_York",
};
const PATTERNS = [
  "daily",
  "weekly",
  "absoluteMonthly",
  "relativeMonthly",
  "absoluteYearly",
  "relativeYearly",
];
const MONTH_INDEX = { first: 0, second: 1, third: 2, fourth: 3, last: -1 };
const DAY_MS = 86_400_000;
/** The tail that makes a date the start of its day in UTC. */
const UTC_MIDNIGHT = "T" + "00:00:00Z";

// ---------------------------------------------------------------------------------------------- time

const clocks = new Map();
function ianaOf(name) {
  if (clocks.has(name)) return name;
  if (WINDOWS_ZONES[name]) return WINDOWS_ZONES[name];
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return name;
  } catch {
    return undefined;
  }
}
function wallClock(ms, zone) {
  if (!clocks.has(zone))
    clocks.set(
      zone,
      new Intl.DateTimeFormat("en-CA", {
        timeZone: zone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
    );
  const parts = clocks.get(zone).formatToParts(new Date(ms));
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}`;
}
function instantOf(local, zone) {
  const asUtc = Date.parse(local.slice(0, 19) + "Z");
  const estimate = asUtc - (Date.parse(wallClock(asUtc, zone) + "Z") - asUtc);
  // UTC and the local clock can be on opposite sides of a clock change.
  return estimate + asUtc - Date.parse(wallClock(estimate, zone) + "Z");
}
/** `startDateTime`/`endDateTime`: the offset in the value, UTC when it has none. */
function parseBound(value) {
  if (typeof value !== "string" || value === "") return NaN;
  return Date.parse(/(Z|[+-]\d{2}:\d{2})$/.test(value) ? value : value + "Z");
}
const stamp = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

function monthDayOf(pattern, date) {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  if (pattern.type.startsWith("absolute")) return Math.min(pattern.dayOfMonth, last);
  const firstWeekday = new Date(Date.UTC(year, month, 1)).getUTCDay();
  const matches = [];
  for (let day = 1; day <= last; day++) {
    if (pattern.daysOfWeek.includes(DAYS[(firstWeekday + day - 1) % 7])) matches.push(day);
  }
  return matches.at(MONTH_INDEX[pattern.index ?? "first"]);
}

// ---------------------------------------------------------------------------------------------- the mailbox

class Mailbox {
  constructor(seed, base, deterministic) {
    this.deterministic = deterministic;
    this.seed = seed;
    this.base = base;
    this.generation = 0;
    this.reset();
  }

  reset() {
    this.generation++;
    this.rev = 1;
    this.sequence = 0;
    this.schedule = new WeakMap();
    this.events = new Map();
    this.tombstones = [];
    this.throttle = { count: 0, retryAfter: 1 };
    this.counts = { requests: 0, invitationsSent: 0, updatesSent: 0, cancellationsSent: 0, answersSent: 0 };
    this.calendars = this.seed.calendars.map((c) => ({ ...c }));
    for (const e of this.seed.events) {
      if (e.seriesMasterId) this.#storeException(this.events.get(e.seriesMasterId), e.originalDate, e);
      else this.#store(e, e.calendarId, e.id);
    }
  }

  defaultCalendar() {
    return this.calendars.find((c) => c.isDefaultCalendar);
  }
  #touch(e) {
    e._rev = ++this.rev;
    e.changeKey = this.deterministic ? `revision-${this.rev}` : randomBytes(12).toString("base64");
    e.lastModifiedDateTime = stamp(Date.UTC(2026, 10, 13, 12, 0, this.rev));
    return e;
  }
  #zone(e) {
    return ianaOf(e.start.timeZone) ?? "UTC";
  }

  #store(input, calendarId, id) {
    const me = { emailAddress: { name: this.seed.user.name, address: this.seed.user.address } };
    const isOrganizer = input.isOrganizer ?? true;
    const e = {
      id: id ?? `evt-${++this.sequence}-${this.deterministic ? "fixed" : randomBytes(6).toString("hex")}`,
      calendarId,
      createdDateTime: stamp(Date.UTC(2026, 10, 13, 12, 0, 0)),
      categories: input.categories ?? [],
      transactionId: input.transactionId ?? null,
      originalStartTimeZone: input.start.timeZone ?? "UTC",
      originalEndTimeZone: input.end.timeZone ?? "UTC",
      reminderMinutesBeforeStart: input.reminderMinutesBeforeStart ?? 15,
      isReminderOn: input.isReminderOn ?? true,
      hasAttachments: input.hasAttachments ?? false,
      subject: input.subject ?? "",
      bodyPreview:
        input.bodyPreview ??
        String(input.body?.content ?? "")
          .replace(/<[^>]*>/g, "")
          .slice(0, 255),
      body: input.body ?? {
        contentType: "html",
        content: input.bodyPreview ? `<p>${input.bodyPreview}</p>` : "",
      },
      importance: input.importance ?? "normal",
      sensitivity: input.sensitivity ?? "normal",
      isAllDay: input.isAllDay ?? false,
      isCancelled: false,
      isOrganizer,
      responseRequested: true,
      seriesMasterId: null,
      showAs: input.showAs ?? "busy",
      type: input.recurrence ? "seriesMaster" : "singleInstance",
      isOnlineMeeting: input.isOnlineMeeting ?? false,
      onlineMeetingProvider: input.isOnlineMeeting
        ? (input.onlineMeetingProvider ?? "teamsForBusiness")
        : "unknown",
      onlineMeeting: input.onlineMeeting ?? null,
      allowNewTimeProposals: input.allowNewTimeProposals ?? true,
      responseStatus: {
        response: isOrganizer ? "organizer" : "notResponded",
        time: ["0001-01-01", "00:00:00Z"].join("T"),
      },
      start: { dateTime: input.start.dateTime.slice(0, 19), timeZone: input.start.timeZone ?? "UTC" },
      end: { dateTime: input.end.dateTime.slice(0, 19), timeZone: input.end.timeZone ?? "UTC" },
      location: input.location ?? { displayName: "", locationType: "default", uniqueIdType: "unknown" },
      recurrence: input.recurrence ?? null,
      attendees: input.attendees ?? [],
      organizer: input.organizer ?? me,
      cancelledOccurrences: [],
    };
    e.iCalUId = `${e.id}@ms-double.example`;
    e.webLink = `https://outlook.ms-double.example/calendar/item/${encodeURIComponent(e.id)}`;
    if (e.isOnlineMeeting)
      e.onlineMeeting = {
        joinUrl: `https://teams.ms-double.example/l/meetup-join/${encodeURIComponent(e.id)}`,
      };
    this.events.set(e.id, this.#touch(e));
    return e;
  }

  #storeException(master, originalDate, changes) {
    const o = this.#occurrence(master, originalDate);
    const zone = this.#zone(master);
    const e = {
      ...master,
      attendees: structuredClone(master.attendees),
      id: o.id,
      type: "exception",
      seriesMasterId: master.id,
      recurrence: null,
      cancelledOccurrences: [],
      _originalDate: originalDate,
      _originalStart: o.startMs,
    };
    e.start = changes.start ?? { dateTime: wallClock(o.startMs, zone), timeZone: master.start.timeZone };
    e.end = changes.end ?? { dateTime: wallClock(o.endMs, zone), timeZone: master.end.timeZone };
    this.events.set(e.id, this.#touch(e));
    return e;
  }

  /** The local dates a series falls on, by its pattern and range. */
  #dates(master) {
    const { pattern, range } = master.recurrence;
    const first = Date.parse(range.startDate + UTC_MIDNIGHT);
    const limit = range.type === "numbered" ? range.numberOfOccurrences : 800;
    const last = range.type === "endDate" ? Date.parse(range.endDate + UTC_MIDNIGHT) : Infinity;
    const interval = pattern.interval ?? 1;
    const weekStart = DAYS.indexOf(pattern.firstDayOfWeek ?? "sunday");
    const weekOf = (ms) => Math.floor((ms / DAY_MS - ((new Date(ms).getUTCDay() - weekStart + 7) % 7)) / 7);
    const d0 = new Date(first);
    const out = [];
    for (
      let ms = first, guard = 0;
      out.length < limit && ms <= last && guard < 20_000;
      ms += DAY_MS, guard++
    ) {
      const d = new Date(ms);
      const months = (d.getUTCFullYear() - d0.getUTCFullYear()) * 12 + d.getUTCMonth() - d0.getUTCMonth();
      let hit = false;
      if (pattern.type === "daily") hit = Math.round((ms - first) / DAY_MS) % interval === 0;
      else if (pattern.type === "weekly")
        hit =
          (weekOf(ms) - weekOf(first)) % interval === 0 &&
          (pattern.daysOfWeek ?? [DAYS[d0.getUTCDay()]]).includes(DAYS[d.getUTCDay()]);
      else {
        const yearly = pattern.type.endsWith("Yearly");
        const active = yearly
          ? (d.getUTCFullYear() - d0.getUTCFullYear()) % interval === 0 &&
            d.getUTCMonth() + 1 === pattern.month
          : months % interval === 0;
        hit = active && d.getUTCDate() === monthDayOf(pattern, d);
      }
      if (hit) out.push(d.toISOString().slice(0, 10));
    }
    return out;
  }

  #occurrence(master, date) {
    const zone = this.#zone(master);
    const startMs = instantOf(`${date}T${master.start.dateTime.slice(11, 19)}`, zone);
    const length =
      instantOf(master.end.dateTime, ianaOf(master.end.timeZone) ?? "UTC") -
      instantOf(master.start.dateTime, zone);
    return { id: `${master.id}.${date}`, date, startMs, endMs: startMs + length };
  }

  #span(e) {
    return {
      startMs: instantOf(e.start.dateTime, ianaOf(e.start.timeZone) ?? "UTC"),
      endMs: instantOf(e.end.dateTime, ianaOf(e.end.timeZone) ?? "UTC"),
    };
  }

  /** Every single instance, occurrence and exception of a calendar, as { id, event, type, startMs, endMs, rev }. */
  instances(calendarId) {
    const out = [];
    for (const e of this.events.values()) {
      if (e.calendarId !== calendarId || e.type === "exception") continue;
      if (e.type === "singleInstance")
        out.push({ id: e.id, event: e, type: e.type, ...this.#span(e), rev: e._rev });
      else {
        // Repeated calendar reads share the generated dates until the master changes.
        let schedule = this.schedule.get(e);
        if (schedule?.rev !== e._rev) {
          schedule = { rev: e._rev, days: this.#dates(e).map((date) => this.#occurrence(e, date)) };
          this.schedule.set(e, schedule);
        }
        for (const o of schedule.days) {
          if (e.cancelledOccurrences.includes(o.id)) continue;
          const x = this.events.get(o.id);
          if (x)
            out.push({
              id: x.id,
              event: x,
              type: "exception",
              ...this.#span(x),
              originalStart: x._originalStart,
              rev: Math.max(x._rev, e._rev),
            });
          else
            out.push({
              id: o.id,
              event: e,
              type: "occurrence",
              startMs: o.startMs,
              endMs: o.endMs,
              originalStart: o.startMs,
              rev: e._rev,
            });
        }
      }
    }
    return out.sort((a, b) => a.startMs - b.startMs || (a.id < b.id ? -1 : 1));
  }

  view(calendarId, fromMs, toMs) {
    return this.instances(calendarId).filter((i) => i.startMs < toMs && i.endMs > fromMs);
  }

  /** One of a calendar's days by its id: a stored event, or an occurrence nobody changed yet. */
  find(id) {
    const stored = this.events.get(id);
    if (stored) return { stored };
    const dot = id.lastIndexOf(".");
    const master = dot > 0 ? this.events.get(id.slice(0, dot)) : undefined;
    if (!master || master.type !== "seriesMaster" || master.cancelledOccurrences.includes(id)) return {};
    const instance = this.instances(master.calendarId).find((i) => i.id === id);
    return instance ? { master, instance } : {};
  }

  /** Turn a generated day into an exception when Graph accepts an answer for that day. */
  materialize(id) {
    const found = this.find(id);
    if (found.stored) return found.stored;
    if (!found.instance) return undefined;
    return this.#storeException(
      found.master,
      found.instance.id.slice(found.instance.id.lastIndexOf(".") + 1),
      {},
    );
  }

  render(i, zoneName) {
    const e = i.event;
    const zone = zoneName ? ianaOf(zoneName) : undefined;
    const at = (ms, own) =>
      e.isAllDay
        ? { dateTime: `${own.dateTime}.0000000`, timeZone: own.timeZone }
        : zone
          ? { dateTime: `${wallClock(ms, zone)}.0000000`, timeZone: zoneName }
          : { dateTime: `${wallClock(ms, "UTC")}.0000000`, timeZone: "UTC" };
    const { calendarId: _c, cancelledOccurrences, _rev, _originalDate, _originalStart, ...shown } = e;
    return {
      "@odata.etag": `W/"${e.changeKey}"`,
      ...shown,
      id: i.id,
      type: i.type,
      seriesMasterId:
        i.type === "occurrence" || i.type === "exception"
          ? e.type === "seriesMaster"
            ? e.id
            : e.seriesMasterId
          : null,
      recurrence: i.type === "seriesMaster" ? e.recurrence : null,
      ...(i.type === "seriesMaster" ? { cancelledOccurrences } : {}),
      ...(i.originalStart !== undefined ? { originalStart: stamp(i.originalStart) } : {}),
      start: at(i.startMs, e.start),
      end: at(i.endMs, e.end),
    };
  }
  renderStored(e, zoneName) {
    return this.render(
      { id: e.id, event: e, type: e.type, ...this.#span(e), originalStart: e._originalStart },
      zoneName,
    );
  }

  create(calendarId, input) {
    if (input.transactionId && !this.forgetTransactions) {
      const same = [...this.events.values()].find((e) => e.transactionId === input.transactionId);
      if (same) return same;
    }
    const e = this.#store(input, calendarId);
    if (e.attendees.length > 0) this.counts.invitationsSent++;
    return e;
  }

  update(id, patch) {
    const found = this.find(id);
    const e =
      found.stored ??
      (found.instance
        ? this.#storeException(
            found.master,
            found.instance.id.slice(found.instance.id.lastIndexOf(".") + 1),
            {},
          )
        : undefined);
    if (!e) return undefined;
    for (const k of [
      "subject",
      "body",
      "categories",
      "importance",
      "sensitivity",
      "isAllDay",
      "showAs",
      "location",
      "attendees",
      "allowNewTimeProposals",
      "reminderMinutesBeforeStart",
      "isReminderOn",
    ])
      if (patch[k] !== undefined) e[k] = patch[k];
    for (const k of ["start", "end"])
      if (patch[k]?.dateTime)
        e[k] = { dateTime: patch[k].dateTime.slice(0, 19), timeZone: patch[k].timeZone ?? e[k].timeZone };
    if (patch.isAllDay !== undefined) {
      e.originalStartTimeZone = e.start.timeZone;
      e.originalEndTimeZone = e.end.timeZone;
    }
    if (patch.body)
      e.bodyPreview = String(patch.body.content ?? "")
        .replace(/<[^>]*>/g, "")
        .slice(0, 255);
    if (patch.recurrence !== undefined && e.type !== "exception") {
      e.recurrence = patch.recurrence;
      e.type = patch.recurrence ? "seriesMaster" : "singleInstance";
    }
    if (patch.isOnlineMeeting === true && !e.isOnlineMeeting) {
      e.isOnlineMeeting = true;
      e.onlineMeetingProvider = patch.onlineMeetingProvider ?? "teamsForBusiness";
      e.onlineMeeting = {
        joinUrl: `https://teams.ms-double.example/l/meetup-join/${encodeURIComponent(e.id)}`,
      };
    }
    if (e.attendees.length > 0 && e.isOrganizer) this.counts.updatesSent++;
    return this.#touch(e);
  }

  remove(id) {
    const found = this.find(id);
    const gone = (eventId, calendarId) => this.tombstones.push({ id: eventId, calendarId, rev: ++this.rev });
    if (found.stored && found.stored.type !== "exception") {
      const e = found.stored;
      if (e.type === "seriesMaster")
        for (const i of this.instances(e.calendarId).filter(
          (x) => x.event === e || x.event.seriesMasterId === e.id,
        ))
          gone(i.id, e.calendarId);
      else gone(e.id, e.calendarId);
      for (const x of [...this.events.values()]) if (x.seriesMasterId === e.id) this.events.delete(x.id);
      this.events.delete(e.id);
      if (e.attendees.length > 0 && e.isOrganizer) this.counts.cancellationsSent++;
      return true;
    }
    const master = found.master ?? (found.stored ? this.events.get(found.stored.seriesMasterId) : undefined);
    if (!master) return false;
    this.events.delete(id);
    master.cancelledOccurrences.push(id);
    master.changeKey = this.deterministic ? `revision-${this.rev + 1}` : randomBytes(12).toString("base64");
    gone(id, master.calendarId);
    return true;
  }

  answer(e, kind, body) {
    e.responseStatus = {
      response: { accept: "accepted", tentativelyAccept: "tentativelyAccepted", decline: "declined" }[kind],
      time: stamp(Date.UTC(2026, 10, 13, 12, 0, this.rev + 1)),
    };
    for (const a of e.attendees)
      if (a.emailAddress?.address === this.seed.user.address) a.status = { ...e.responseStatus };
    if (body.sendResponse !== false) this.counts.answersSent++;
    this.#touch(e);
  }

  /** What a delta round hands over since `since`: removed first, then changed; everything when `since` is 0. */
  changes(calendarId, fromMs, toMs, since, zoneName) {
    const inView = this.view(calendarId, fromMs, toMs);
    if (since === 0)
      return inView.map((i) => ({ "@odata.type": "#microsoft.graph.event", ...this.render(i, zoneName) }));
    const ids = new Set(inView.map((i) => i.id));
    const removed = new Set(
      this.tombstones.filter((t) => t.calendarId === calendarId && t.rev > since).map((t) => t.id),
    );
    // An event changed so that it left the range is handed over as removed, as Microsoft's page says.
    for (const i of this.instances(calendarId))
      if (i.rev > since && !ids.has(i.id) && i.type !== "occurrence") removed.add(i.id);
    // A series' own record is in no view: a changed series is handed over as removed, beside its days.
    for (const e of this.events.values())
      if (e.calendarId === calendarId && e.type === "seriesMaster" && e._rev > since) removed.add(e.id);
    return [
      ...[...removed]
        .filter((id) => !ids.has(id))
        .map((id) => ({ "@odata.type": "#microsoft.graph.event", id, "@removed": { reason: "deleted" } })),
      ...inView
        .filter((i) => i.rev > since)
        .map((i) => ({ "@odata.type": "#microsoft.graph.event", ...this.render(i, zoneName) })),
    ];
  }
}

// ---------------------------------------------------------------------------------------------- the HTTP side

const encodeState = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function decodeState(token) {
  try {
    return JSON.parse(Buffer.from(String(token), "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
}

function escHtml(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * A body as Exchange hands it out (the `exchange` option). Without the text preference it is markup,
 * whatever it was written as: a body written as text comes back in the wrapper Exchange converts text
 * with. With the preference it is text. Graph's "Get event": "If the header is not specified, the body
 * property is returned in HTML format."
 */
function exchangeBody(body, wantsText) {
  if (!body || typeof body.content !== "string") return body;
  if (body.contentType === "text") {
    if (wantsText) return { contentType: "text", content: body.content };
    if (body.content === "") return { contentType: "html", content: "" };
    const lines = escHtml(body.content).replaceAll("\r\n", "\n").replaceAll("\n", "<br>\r\n");
    return {
      contentType: "html",
      content: `<html>\r\n<head>\r\n<meta http-equiv="Content-Type" content="text/html; charset=utf-8">\r\n<meta name="Generator" content="Microsoft Exchange Server">\r\n<!-- converted from text -->\r\n<style><!-- .EmailQuote { margin-left: 1pt; padding-left: 4pt; border-left: #800000 2px solid; } --></style></head>\r\n<body>\r\n<font size="2"><span style="font-size:11pt;"><div class="PlainText">${lines}</div></span></font>\r\n</body>\r\n</html>\r\n`,
    };
  }
  if (!wantsText || body.keepMarkup) return { contentType: "html", content: body.content };
  const text = body.content
    .replace(/<br\s*\/?>(\r?\n)?/gi, "\n")
    .replace(/<\/p>|<\/div>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
  return { contentType: "text", content: text.replace(/^\s+|\s+$/g, "") };
}

function handler(box, token, hosts, log, htmlEventBodies, exchange, seen) {
  return async (req, res) => {
    const requestId = randomUUID();
    const send = (status, body, headers = {}) => {
      const text = body === undefined ? "" : JSON.stringify(body);
      res.writeHead(status, {
        ...(text
          ? {
              "Content-Type":
                "application/json;odata.metadata=minimal;odata.streaming=true;IEEE" +
                "754Compatible=false;charset=utf-8",
            }
          : {}),
        "OData-Version": "4.0",
        "request-id": requestId,
        "client-request-id": requestId,
        ...headers,
      });
      res.end(text);
      return status;
    };
    const fail = (status, code, message, headers) =>
      send(
        status,
        {
          error: {
            code,
            message,
            innerError: {
              date: stamp(Date.now()).slice(0, 19),
              "request-id": requestId,
              "client-request-id": requestId,
            },
          },
        },
        headers,
      );

    const url = new URL(req.url, box.base);
    const done = (status, route) => log(`${req.method} ${route} ${status}`);
    if (!hosts.includes(req.headers.host ?? ""))
      return done(
        fail(421, "DoubleRefusesHost", "The double answers only on its own loopback address."),
        "refused-host",
      );
    const sent = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (sent === undefined)
      return done(
        fail(401, "InvalidAuthenticationToken", "Access token is empty.", {
          "WWW-Authenticate":
            'Bearer realm="", authorization_uri="https://login.microsoftonline.com/common/oauth2/authorize"',
        }),
        "no-token",
      );
    if (sent !== token)
      return done(
        fail(401, "InvalidAuthenticationToken", "Access token validation failure.", {
          "WWW-Authenticate":
            'Bearer realm="", authorization_uri="https://login.microsoftonline.com/common/oauth2/authorize", error="invalid_token"',
        }),
        "wrong-token",
      );

    let raw = "";
    for await (const chunk of req) raw += chunk;
    let body = {};
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        return done(
          fail(
            400,
            "BadRequest",
            "Unable to read JSON request payload. Please ensure Content-Type header is set and payload is of valid JSON format.",
          ),
          "bad-json",
        );
      }
    }
    const q = Object.fromEntries([...url.searchParams].map(([k, v]) => [k.toLowerCase(), v]));
    const path = url.pathname;

    // The double's own switches.
    if (path.startsWith("/__double/")) {
      const what = path.slice("/__double/".length);
      if (req.method === "POST" && what === "reset") return (box.reset(), done(send(204), "double-reset"));
      if (req.method === "POST" && what === "expire-sync-state")
        return (box.generation++, done(send(204), "double-expire-sync-state"));
      if (req.method === "POST" && what === "throttle")
        return (
          (box.throttle = { count: Number(body.count ?? 1), retryAfter: Number(body.retryAfter ?? 1) }),
          done(send(204), "double-throttle")
        );
      if (req.method === "GET" && what === "state")
        return done(
          send(200, {
            ...box.counts,
            events: box.events.size,
            calendars: box.calendars.length,
            removed: box.tombstones.length,
          }),
          "double-state",
        );
      return done(fail(404, "DoubleHasNoSuchSwitch", "No such switch."), "double-unknown");
    }
    if (!path.startsWith("/v1.0/me/"))
      return done(
        fail(
          400,
          "BadRequest",
          `Resource not found for the segment '${path.split("/").filter(Boolean)[0] ?? ""}'.`,
        ),
        "outside-v1",
      );

    box.counts.requests++;
    seen({ method: req.method, path, prefer: req.headers.prefer ?? null, body });
    if (box.throttle.count > 0) {
      box.throttle.count--;
      return done(
        fail(429, "TooManyRequests", "Please retry again later.", {
          "Retry-After": String(box.throttle.retryAfter),
        }),
        "throttled",
      );
    }

    const rest = path.slice("/v1.0/me".length);
    const prefer = String(req.headers.prefer ?? "");
    const wantsText = prefer.includes('outlook.body-content-type="text"');
    const asExchange = (record, text = wantsText) =>
      exchange ? { ...record, body: exchangeBody(record.body, text) } : record;
    const asRequested = (record) => {
      if (exchange) return asExchange(record, wantsText && !exchange.pagesKeepMarkup);
      if (
        prefer.includes('outlook.body-content-type="text"') &&
        record.body?.contentType === "html" &&
        !record.body.keepMarkup
      )
        return {
          ...record,
          body: { contentType: "text", content: record.body.content.replace(/<[^>]*>/g, "") },
        };
      return record;
    };
    const zoneName = /outlook\.timezone="([^"]+)"/.exec(prefer)?.[1];
    if (zoneName && !ianaOf(zoneName))
      return done(
        fail(400, "TimeZoneNotSupportedException", "A valid TimeZone value must be specified."),
        "bad-zone",
      );
    const calendarOf = (id) =>
      id === undefined ? box.defaultCalendar() : box.calendars.find((c) => c.id === decodeURIComponent(id));
    const notFound = (route) =>
      done(fail(404, "ErrorItemNotFound", "The specified object was not found in the store."), route);
    const unsupported = (names, route) => {
      const used = Object.keys(q).filter((k) => k.startsWith("$") && !names.includes(k));
      return used.length > 0
        ? done(
            fail(501, "DoubleDoesNotImplement", `The double does not implement: ${used.join(", ")}.`),
            route,
          )
        : undefined;
    };
    const window = () => {
      const fromMs = parseBound(q.startdatetime);
      const toMs = parseBound(q.enddatetime);
      return Number.isNaN(fromMs) || Number.isNaN(toMs) ? undefined : { fromMs, toMs };
    };
    const noWindow = (route) =>
      done(
        fail(
          400,
          "ErrorInvalidParameter",
          "This request requires a time window specified by the query string parameters StartDateTime and EndDateTime.",
        ),
        route,
      );
    const select = (o) =>
      q.$select
        ? Object.fromEntries(
            Object.entries(o).filter(
              ([k]) =>
                k === "id" ||
                k.startsWith("@") ||
                q.$select
                  .split(",")
                  .map((s) => s.trim())
                  .includes(k),
            ),
          )
        : o;
    let m;

    // GET /me/calendars
    if (req.method === "GET" && rest === "/calendars") {
      if (unsupported([], "calendars")) return;
      const owner = { name: box.seed.user.name, address: box.seed.user.address };
      return done(
        send(200, {
          "@odata.context": `${box.base}/$metadata#users('me')/calendars`,
          value: box.calendars.map((c) => ({
            ...c,
            changeKey: "double",
            owner: c.owner ?? owner,
            allowedOnlineMeetingProviders: ["teamsForBusiness"],
            defaultOnlineMeetingProvider: "teamsForBusiness",
            isTallyingResponses: c.isDefaultCalendar,
            isRemovable: !c.isDefaultCalendar,
            hexColor: "",
          })),
        }),
        "calendars",
      );
    }

    // GET …/calendarView/delta
    if (
      req.method === "GET" &&
      (m = /^(?:\/calendars\/([^/]+)|\/calendar)?\/calendarView\/delta$/.exec(rest))
    ) {
      const route = "calendar-view-delta";
      const calendar = calendarOf(m[1]);
      if (!calendar) return notFound(route);
      const deltaUrl = `${box.base}/me${m[1] ? `/calendars/${m[1]}` : ""}/calendarView/delta`;
      const size = Math.max(1, Number(/odata\.maxpagesize=(\d+)/.exec(prefer)?.[1] ?? 50));
      const given = q.$skiptoken ?? q.$deltatoken;
      let state;
      if (given !== undefined) {
        state = decodeState(given);
        if (!state || state.g !== box.generation || state.c !== calendar.id) {
          const fresh =
            state?.s !== undefined
              ? `${deltaUrl}?startDateTime=${encodeURIComponent(stamp(state.s))}&endDateTime=${encodeURIComponent(stamp(state.e))}`
              : deltaUrl;
          return done(
            fail(
              410,
              "SyncStateNotFound",
              "The sync state generation is not found; a full synchronization is required.",
              { Location: fresh },
            ),
            route,
          );
        }
        if (q.$deltatoken !== undefined) state = { ...state, k: "skip", snap: box.rev, o: 0 };
      } else {
        const refused = ["$select", "$filter", "$orderby", "$search", "$expand"].filter(
          (k) => q[k] !== undefined,
        );
        if (refused.length > 0)
          return done(
            fail(
              400,
              "ErrorInvalidUrlQuery",
              `The following parameters are not supported with change tracking over the 'CalendarView' resource: '${refused.join(", ")}'.`,
            ),
            route,
          );
        const w = window();
        if (!w) return noWindow(route);
        state = {
          k: "skip",
          g: box.generation,
          c: calendar.id,
          s: w.fromMs,
          e: w.toMs,
          since: 0,
          snap: box.rev,
          o: 0,
        };
      }
      const all = box.changes(calendar.id, state.s, state.e, state.since, zoneName);
      const page = all.slice(state.o, state.o + size);
      const more = state.o + size < all.length;
      const link = more
        ? { "@odata.nextLink": `${deltaUrl}?$skiptoken=${encodeState({ ...state, o: state.o + size })}` }
        : {
            "@odata.deltaLink": `${deltaUrl}?$deltatoken=${encodeState({ k: "delta", g: state.g, c: state.c, s: state.s, e: state.e, since: state.snap })}`,
          };
      return done(
        send(200, {
          "@odata.context": `${box.base}/$metadata#Collection(event)`,
          ...link,
          value: page.map(asRequested),
        }),
        route,
      );
    }

    // GET …/calendarView
    if (req.method === "GET" && (m = /^(?:\/calendars\/([^/]+)|\/calendar)?\/calendarView$/.exec(rest))) {
      const route = "calendar-view";
      const calendar = calendarOf(m[1]);
      if (!calendar) return notFound(route);
      if (unsupported(["$top", "$skip", "$select"], route)) return;
      const w = window();
      if (!w) return noWindow(route);
      const top = Number(q.$top ?? 10);
      const skip = Number(q.$skip ?? 0);
      if (!Number.isInteger(top) || top < 1 || top > 1000)
        return done(
          fail(400, "ErrorInvalidUrlQuery", "The value of $top must be between 1 and 1000."),
          route,
        );
      const all = box.view(calendar.id, w.fromMs, w.toMs);
      const next = new URL(url.href);
      next.searchParams.set("$top", String(top));
      next.searchParams.set("$skip", String(skip + top));
      return done(
        send(200, {
          "@odata.context": `${box.base}/$metadata#users('me')/calendars('${calendar.id}')/calendarView`,
          value: all.slice(skip, skip + top).map((i) => select(box.render(i, zoneName))),
          ...(skip + top < all.length ? { "@odata.nextLink": next.href } : {}),
        }),
        route,
      );
    }

    if (req.method === "GET" && (m = /^\/calendars\/([^/]+)\/events$/.exec(rest))) {
      const route = "events-list";
      if (unsupported(["$select", "$orderby", "$top", "$skip"], route)) return;
      const calendar = calendarOf(m[1]);
      if (!calendar) return notFound(route);
      const events = [...box.events.values()].filter((event) => event.calendarId === calendar.id);
      if (q.$orderby === "createdDateTime desc")
        events.sort((a, b) => b.createdDateTime.localeCompare(a.createdDateTime));
      const skip = Number(q.$skip ?? 0);
      const top = Math.min(Number(q.$top ?? events.length), box.eventsPageSize);
      const next = new URL(url.href);
      next.searchParams.set("$skip", String(skip + top));
      return done(
        send(200, {
          value: events.slice(skip, skip + top).map((event) => select(box.renderStored(event, zoneName))),
          ...(skip + top < events.length ? { "@odata.nextLink": next.href } : {}),
        }),
        route,
      );
    }

    // POST …/events
    if (req.method === "POST" && (m = /^(?:\/calendars\/([^/]+)|\/calendar)?\/events$/.exec(rest))) {
      const route = "event-create";
      const calendar = calendarOf(m[1]);
      if (!calendar) return notFound(route);
      if (!calendar.canEdit)
        return done(
          fail(403, "ErrorAccessDenied", "Access is denied. Check credentials and try again."),
          route,
        );
      if (!body.start?.dateTime || !body.end?.dateTime)
        return done(
          fail(400, "ErrorPropertyValidationFailure", "At least one property failed validation."),
          route,
        );
      if (body.recurrence && !PATTERNS.includes(body.recurrence.pattern?.type))
        return done(
          fail(501, "DoubleDoesNotImplement", "The double does not implement this recurrence pattern."),
          route,
        );
      return done(
        send(201, {
          "@odata.context": `${box.base}/$metadata#users('me')/calendars('${calendar.id}')/events/$entity`,
          ...asExchange(box.renderStored(box.create(calendar.id, body), zoneName)),
        }),
        route,
      );
    }

    // …/events/{id}[/accept|/tentativelyAccept|/decline|/instances]
    if (
      (m =
        /^(?:\/calendars\/([^/]+)|\/calendar)?\/events\/([^/]+)(?:\/(accept|tentativelyAccept|decline|instances))?$/.exec(
          rest,
        ))
    ) {
      const id = decodeURIComponent(m[2]);
      const action = m[3];
      const found = box.find(id);
      const route = `event-${action ?? req.method.toLowerCase()}`;
      if (m[1] && (!calendarOf(m[1]) || (found.stored && found.stored.calendarId !== calendarOf(m[1]).id)))
        return notFound(route);
      if (!found.stored && !found.instance) return notFound(route);
      const shown = () =>
        found.stored ? box.renderStored(found.stored, zoneName) : box.render(found.instance, zoneName);
      const stale =
        req.headers["if-match"] &&
        found.stored &&
        req.headers["if-match"] !== `W/"${found.stored.changeKey}"`;

      if (action === "instances" && req.method === "GET") {
        if (!found.stored || found.stored.type !== "seriesMaster")
          return done(fail(400, "ErrorInvalidRequest", "The event is not a series master."), route);
        const w = window();
        if (!w) return noWindow(route);
        const days = box
          .view(found.stored.calendarId, w.fromMs, w.toMs)
          .filter((i) => i.event === found.stored || i.event.seriesMasterId === id);
        return done(
          send(200, {
            "@odata.context": `${box.base}/$metadata#users('me')/events('${id}')/instances`,
            value: days.map((i) => box.render(i, zoneName)),
          }),
          route,
        );
      }
      if (action && req.method === "POST") {
        const e = box.materialize(id);
        if (!e) return notFound(route);
        if (e.isOrganizer)
          return done(
            fail(
              400,
              "ErrorInvalidRequest",
              "Your request can't be completed. You can't respond to this meeting because you're the meeting organizer.",
            ),
            route,
          );
        if (body.proposedNewTime && action === "accept")
          return done(
            fail(
              400,
              "ErrorInvalidRequest",
              "A new time can be proposed only with a tentative answer or a decline.",
            ),
            route,
          );
        if (body.proposedNewTime && body.sendResponse === false)
          return done(
            fail(400, "ErrorInvalidRequest", "A new time proposal requires the response to be sent."),
            route,
          );
        if (body.proposedNewTime && !e.allowNewTimeProposals)
          return done(
            fail(
              400,
              "ErrorInvalidRequest",
              "The organizer does not allow new time proposals for this event.",
            ),
            route,
          );
        box.answer(e, action, body);
        return done(send(202), route);
      }
      if (action)
        return done(fail(405, "MethodNotAllowed", "The HTTP method is not allowed on this resource."), route);
      if (req.method === "GET") {
        if (unsupported(["$select", "$expand"], route)) return;
        const expanded = q.$expand?.split(",") ?? [];
        for (const field of expanded) {
          if (!["attachments($select=id)", "extensions", "exceptionOccurrences"].includes(field))
            return done(fail(501, "DoubleDoesNotImplement", "Unsupported event expansion."), route);
        }
        const exceptions = box.events.values().filter((event) => event.seriesMasterId === id);
        const record = exchange ? asExchange(shown()) : asRequested(shown());
        if (
          htmlEventBodies &&
          record.body?.contentType === "text" &&
          !prefer.includes('outlook.body-content-type="text"')
        ) {
          record.body = { contentType: "html", content: `<p>${escHtml(record.body.content)}</p>` };
        }
        return done(
          send(200, {
            "@odata.context": `${box.base}/$metadata#users('me')/events/$entity`,
            ...select(record),
            ...(expanded.includes("exceptionOccurrences") && {
              exceptionOccurrences: Array.from(exceptions, (event) => box.renderStored(event, zoneName)),
            }),
            ...(expanded.includes("attachments($select=id)") && { attachments: [] }),
            ...(expanded.includes("extensions") && { extensions: [] }),
          }),
          route,
        );
      }
      if (req.method === "PATCH") {
        if (stale)
          return done(
            fail(
              412,
              "ErrorIrresolvableConflict",
              "The send or update operation could not be performed because the change key passed in the request does not match the current change key for the item.",
            ),
            route,
          );
        if (body.recurrence && !PATTERNS.includes(body.recurrence.pattern?.type))
          return done(
            fail(501, "DoubleDoesNotImplement", "The double does not implement this recurrence pattern."),
            route,
          );
        // Graph's "Update event" does not say what format a PATCH answers the body in: markup as a read does, or (`writesAnswerText`) text.
        return done(
          send(200, {
            "@odata.context": `${box.base}/$metadata#users('me')/events/$entity`,
            ...asExchange(
              box.renderStored(box.update(id, body), zoneName),
              wantsText || exchange?.writesAnswerText === true,
            ),
          }),
          route,
        );
      }
      if (req.method === "DELETE") {
        if (stale)
          return done(
            fail(
              412,
              "ErrorIrresolvableConflict",
              "The send or update operation could not be performed because the change key passed in the request does not match the current change key for the item.",
            ),
            route,
          );
        box.remove(id);
        return done(send(204), route);
      }
    }
    return done(
      fail(501, "DoubleDoesNotImplement", "The double does not implement this call."),
      "not-implemented",
    );
  };
}

/**
 * Starts the double on 127.0.0.1. `port` 0 takes a free one (a test's own double).
 * Resolves to its Graph base address, its token, and `close()`.
 */
export function startMsDouble({
  forgetTransactions = false,
  eventsPageSize = Infinity,
  port = 8822,
  token = randomBytes(32).toString("base64url"),
  seed = structuredClone(initial),
  log = () => {},
  htmlEventBodies = false,
  deterministic = false,
  prepare = () => {},
  exchange = null,
  seen = () => {},
} = {}) {
  return new Promise((resolve, reject) => {
    const hosts = [];
    prepare(seed);
    const box = new Mailbox(seed, "", deterministic);
    // The deduplication window can expire while the event still carries its transaction id.
    box.forgetTransactions = forgetTransactions;
    box.eventsPageSize = eventsPageSize;
    const server = createServer((req, res) =>
      handler(
        box,
        token,
        hosts,
        log,
        htmlEventBodies,
        exchange,
        seen,
      )(req, res).catch(() => res.headersSent || (res.writeHead(500), res.end())),
    );
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const at = server.address().port;
      hosts.push(`127.0.0.1:${at}`, `localhost:${at}`);
      box.base = `http://127.0.0.1:${at}/v1.0`;
      resolve({
        base: box.base,
        origin: `http://127.0.0.1:${at}`,
        token,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
