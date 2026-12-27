import { intlZones, MAX_LINE_CHARS } from "@ohmail/cal-core";
import { expect, it } from "vitest";
import { previewWhereTooLong, recordOf } from "../src/microsoft/convert.js";

/** A record of one day, as the calendar view hands it over. */
const frame = {
  id: "evt-kept",
  type: "singleInstance",
  iCalUId: "kept@pottery.example",
  subject: "Kept",
  start: { dateTime: "2026-11-17T09:00:00", timeZone: "UTC" },
  end: { dateTime: "2026-11-17T10:00:00", timeZone: "UTC" },
};

it("keeps the second line of a body whose kind is written as text with another spelling", () => {
  const raw = {
    ...frame,
    bodyPreview: "First line",
    body: { contentType: "Text", content: "First line\nRoom 34" },
  };
  expect(recordOf(raw, intlZones(), 0)).toMatchObject({
    kind: "item",
    item: { kind: "upsert", event: { description: "First line\nRoom 34" } },
  });
});

it("reads a kind spelled in capitals as text, and a body in markup by its preview alone", () => {
  const zones = intlZones();
  const capitals = {
    ...frame,
    bodyPreview: "The first words",
    body: { contentType: "TEXT", content: "w".repeat(MAX_LINE_CHARS + 1) },
  };
  // Over the line ceiling this is the preview either way the record comes in, not a record left out.
  // The reader's ask does take the body off, as it does for the small-letter spelling.
  expect(previewWhereTooLong(capitals)).not.toBe(capitals);
  expect(recordOf(capitals, zones, 0)).toMatchObject({
    kind: "item",
    item: { kind: "upsert", event: { description: "The first words" } },
  });
  expect(recordOf(previewWhereTooLong(capitals), zones, 0)).toMatchObject({
    kind: "item",
    item: { kind: "upsert", event: { description: "The first words" } },
  });
  // Markup is never taken apart here: only the preview is read.
  const markup = {
    ...frame,
    bodyPreview: "The first words",
    body: { contentType: "html", content: "<p>Room</p>" },
  };
  expect(recordOf(markup, zones, 0)).toMatchObject({
    kind: "item",
    item: { kind: "upsert", event: { description: "The first words" } },
  });
});
