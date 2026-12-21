import { intlZones } from "@ohmail/cal-core";
import { expect, it } from "vitest";
import { recordOf } from "../../cal-providers/src/microsoft/convert.js";
import { rowsOfObject } from "../src/calendar/map.js";
import { writeCallOf } from "../src/calendar/write-request.js";

const zones = intlZones();
const guest = ["river", "example.test"].join("@");
const host = ["brook", "example.test"].join("@");
const owners = new Set([guest]);
const now = Date.UTC(2026, 11, 21, 9);
function meeting(changeKey: string, utc: boolean, delay = 0) {
  const time = (hour: number) => ({
    dateTime: new Date(Date.UTC(2026, 11, 22, hour + (utc ? 0 : 1), delay)).toISOString().slice(0, 19),
    timeZone: utc ? "UTC" : "W. Europe Standard Time",
  });
  const result = recordOf(
    {
      id: "workshop",
      iCalUId: "stoneware",
      changeKey,
      type: "singleInstance",
      subject: "Stoneware",
      start: time(10),
      end: time(11),
      isOrganizer: false,
      organizer: { emailAddress: { address: host } },
      attendees: [{ type: "required", emailAddress: { address: guest }, status: { response: "none" } }],
      responseStatus: { response: "notResponded" },
    },
    zones,
    now,
  );
  if (result.kind !== "item" || result.item.kind !== "upsert") throw new Error("Unreadable meeting");
  return result.item;
}

it("recognizes the reviewed Graph invitation in UTC and refuses a reschedule or a different meeting", () => {
  const first = meeting("before", false);
  const mapped = rowsOfObject([first], { zones, ownAddresses: owners, principal: guest, ownCalendar: true });
  if (!mapped.ok) throw new Error(mapped.reason);
  const { values, invitees } = mapped.rows[0]!;
  const call = writeCallOf({
    place: "microsoft",
    owners,
    organizer: null,
    access: "owner",
    to: null,
    zones,
    now,
    firstAttempt: true,
    event: {
      ...values,
      answerGuests: invitees,
      changedDays: 0,
      excludesByRule: false,
      reachesForward: false,
      ownInvitee: guest,
    },
    base: first.version,
    act: {
      kind: "calendar_event_answer",
      answer: "accepted",
      eventId: "clay",
      scope: { kind: "record" },
      base: new Date(now).toISOString(),
    },
  });
  if (call.kind !== "answer") throw new Error(call.kind);
  const same = call.target.sameInvitation;
  const current = meeting("after", true);
  expect(same?.(current)).toBe(true);
  expect(same?.(meeting("after", true, 15))).toBe(false);
  for (const change of [{ sequence: 1 }, { summary: "Porcelain" }, { uid: "other" }, { attendees: [] }])
    expect(same?.({ ...current, event: { ...current.event, ...change } })).toBe(false);
  expect(same?.({ ...current, selfResponse: "DECLINED" })).toBe(false);
});
