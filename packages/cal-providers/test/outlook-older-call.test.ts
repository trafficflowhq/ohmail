/**
 * Where the call link comes from: Graph's older meeting field onlineMeetingUrl is used when the
 * newer onlineMeeting.joinUrl is absent or blank. The first usable joinUrl wins.
 */
import { intlZones } from "@ohmail/cal-core";
import { expect, it } from "vitest";
import { recordOf } from "../src/microsoft/convert.js";

const zones = intlZones();

/** One meeting at a set hour, with call fields given or left out as the case asks. */
const meeting = (over: Record<string, unknown> = {}) => ({
  id: "a",
  type: "singleInstance",
  iCalUId: "uid-a@hall.example",
  start: { dateTime: "2026-05-10T10:00:00", timeZone: "UTC" },
  end: { dateTime: "2026-05-10T11:00:00", timeZone: "UTC" },
  ...over,
});

it("keeps the older onlineMeetingUrl when the newer joinUrl is absent or blank", () => {
  const noMeeting = recordOf(meeting({ onlineMeetingUrl: "https://meet.example/old" }), zones, 0);
  expect(noMeeting).toMatchObject({
    kind: "item",
    item: { kind: "upsert", event: { url: "https://meet.example/old" } },
  });
  const blankJoin = recordOf(
    meeting({ onlineMeeting: { joinUrl: " " }, onlineMeetingUrl: "https://meet.example/old" }),
    zones,
    0,
  );
  expect(blankJoin).toMatchObject({
    kind: "item",
    item: { kind: "upsert", event: { url: "https://meet.example/old" } },
  });
});

it("prefers the usable joinUrl, and leaves the link out when only an http link is given", () => {
  const both = recordOf(
    meeting({
      onlineMeeting: { joinUrl: "https://meet.example/new" },
      onlineMeetingUrl: "https://meet.example/old",
    }),
    zones,
    0,
  );
  expect(both).toMatchObject({
    kind: "item",
    item: { kind: "upsert", event: { url: "https://meet.example/new" } },
  });
  const onlyHttp = recordOf(meeting({ onlineMeetingUrl: "http://meet.example/old" }), zones, 0);
  expect(onlyHttp).toMatchObject({ kind: "item", item: { kind: "upsert", event: { url: null } } });
});
