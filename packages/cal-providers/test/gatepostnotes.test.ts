import { intlZones } from "@ohmail/cal-core";
import { expect, it } from "vitest";
import { recordOf } from "../src/microsoft/convert.js";

const base = {
  id: "evt",
  subject: "Workshop",
  iCalUId: "workshop",
  type: "singleInstance",
  start: { dateTime: "2026-12-28T09:00:00", timeZone: "UTC" },
  end: { dateTime: "2026-12-28T10:00:00", timeZone: "UTC" },
  bodyPreview: "Gate 3",
};
const zones = intlZones();

it("reads the preview when the text body is only whitespace", () => {
  const raw = { ...base, body: { contentType: "text", content: " \r\n\t" } };
  expect(recordOf(raw, zones, 0)).toMatchObject({
    kind: "item",
    item: { kind: "upsert", event: { description: "Gate 3" } },
  });
});

it("keeps a text body that holds words verbatim", () => {
  const raw = { ...base, body: { contentType: "text", content: " Door 4 " } };
  expect(recordOf(raw, zones, 0)).toMatchObject({
    kind: "item",
    item: { kind: "upsert", event: { description: " Door 4 " } },
  });
});
