import { MS_GRAPH_BASE } from "../../src/microsoft/index.js";
import { expect } from "vitest";
import type { Graph } from "../microsoft.live.ts";

/** The two mailboxes have different ids for the same meeting. Delivery takes two reads. */
export function graphReplay(host: string, guest: string, at: (day: number, hour?: number) => string): Graph {
  let subject = "",
    transactionId = "",
    reads = 0;
  let series = "none",
    day = "none",
    cancelled = false,
    moved = false;
  let meeting: Record<string, any> = {};
  const event = (index: number, other = false) => {
    const changed = index === 3 && moved;
    return {
      id: changed ? "rotated" : (other ? "guest-day-" : "day-") + index,
      seriesMasterId: other ? "invitation" : "meeting",
      type: changed || (index === 0 && day !== series) ? "exception" : "occurrence",
      originalStart: at(index * 7),
      isOrganizer: !other,
      iCalUId: "day-" + index,
      changeKey: "revision",
      originalStartTimeZone: "UTC",
      originalEndTimeZone: "UTC",
      responseStatus: { response: index === 0 ? day : series },
      end: { dateTime: at(changed ? 25 : index * 7, 1).slice(0, 19), timeZone: "UTC" },
      start: { dateTime: at(changed ? 25 : index * 7).slice(0, 19), timeZone: "UTC" },
      subject,
      organizer: { emailAddress: { address: host } },
      attendees: [{ emailAddress: { address: guest }, status: { response: index === 0 ? day : series } }],
    };
  };
  return async (other, path, method = "GET", body = {}) => {
    const calendar = {
      id: "default",
      isDefaultCalendar: true,
      canEdit: true,
      owner: { address: other ? guest : host },
    };
    if (path === "/me/calendars") return { value: [calendar] };
    if (path === "/me/calendar") return calendar;
    if (path.startsWith("/users/") && other) return { owner: { address: host }, canEdit: true };
    if (path === "/me/events" && method === "POST" && !other) {
      expect(body.attendees.map((a: any) => a.emailAddress.address === guest)).toEqual([true]);
      expect(body.recurrence.range.numberOfOccurrences).toBe(4);
      meeting = body;
      meeting.recurrence.range.recurrenceTimeZone = "UTC";
      meeting.recurrence.pattern.firstDayOfWeek = "monday";
      subject = body.subject;
      transactionId = body.transactionId;
      return { id: "meeting", iCalUId: "shared", type: "seriesMaster", ...body };
    }
    const master = {
      ...meeting,
      changeKey: "revision",
      isOrganizer: !other,
      responseStatus: { response: series },
      originalStartTimeZone: "UTC",
      originalEndTimeZone: "UTC",
      subject,
      transactionId,
      organizer: { emailAddress: { address: host } },
      attendees: [{ emailAddress: { address: guest }, status: { response: series } }],
      type: "seriesMaster",
      iCalUId: "shared",
      id: other ? "invitation" : "meeting",
    };
    const viewPath = "/me/calendars/default/calendarView/delta";
    if (path.startsWith(viewPath + "?")) {
      const query = new URLSearchParams(path.split("?")[1]);
      const from = Date.parse(query.get("startDateTime")!);
      const to = Date.parse(query.get("endDateTime")!);
      const rows =
        other && ++reads === 1
          ? []
          : [0, 1, 2, 3]
              .filter((i) => !cancelled || i !== 1)
              .map((i) => event(i, other))
              .filter((e) => {
                const ms = Date.parse(e.start.dateTime + "Z");
                return from <= ms && ms < to;
              });
      const offset = Number(query.get("offset"));
      const more = offset + 2 < rows.length;
      query.set("offset", String(offset + 2));
      return {
        value: rows.slice(offset, offset + 2),
        [more ? "@odata.nextLink" : "@odata.deltaLink"]: MS_GRAPH_BASE + viewPath + "?" + query,
      };
    }
    if (path === "/me/calendars/default/events/" + master.id) return master;
    if (other && path === "/me/events/invitation") return master;
    if (other && path.split("?")[0] === "/me/events/guest-day-0") return event(0, true);
    if (path.startsWith("/me/events?")) return { value: subject ? [master] : [] };
    if (path === "/me/events/meeting" && method === "DELETE") {
      subject = "";
      return {};
    }
    if (path === "/me/events/meeting") return master;
    if (path.includes("/instances?")) {
      const rows = [0, 1, 2, 3].filter((i) => !cancelled || i !== 1).map((i) => event(i, other));
      const query = new URLSearchParams(path.split("?")[1]);
      return {
        value: rows.filter(
          (x) =>
            Date.parse(x.start.dateTime + "Z") >= Date.parse(query.get("startDateTime")!) &&
            Date.parse(x.start.dateTime + "Z") < Date.parse(query.get("endDateTime")!),
        ),
      };
    }
    if (other && method === "POST" && body.sendResponse === true) {
      if (path === "/me/events/invitation/accept") {
        series = day = "accepted";
        return {};
      }
      if (path === "/me/events/guest-day-0/tentativelyAccept") {
        day = "tentativelyAccepted";
        return {};
      }
    }
    if (!other && path === "/me/events/day-1" && method === "DELETE") {
      cancelled = true;
      return {};
    }
    if (!other && path === "/me/events/day-3" && method === "PATCH") {
      expect(Date.parse(body.start.dateTime + "Z")).toBe(Date.parse(at(25)));
      moved = true;
      return event(3);
    }
    throw Error("unrecorded request");
  };
}
