import { formatRRule, intlZones, plainDate, unescapeText } from "@ohmail/cal-core";
import { expect, it } from "vitest";
import { ICLOUD_CALDAV_START } from "../src/address.js";
import { makeWriter } from "../src/caldav/index.js";
import type { Connection, WriteAnswer } from "../src/port.js";
import { caseText, coreDays, PROOF_CASES } from "./support/repeat-proof.js";

const signal = new AbortController().signal;
const connection: Connection = {
  provider: "caldav",
  start: ICLOUD_CALDAV_START,
  credential: { kind: "basic", user: "test", password: () => "test" },
};
const cal = { id: new URL("/events/", ICLOUD_CALDAV_START).href };
const key = { hex: "ab".repeat(16) };

function capture() {
  return makeWriter({
    clock: { now: () => Date.UTC(2026, 10, 1) },
    zones: intlZones(),
    http: {
      async request(url, req) {
        if (req.method !== "PUT") return { arrived: false, reason: "unavailable" };
        return {
          arrived: true,
          status: 201,
          url,
          hops: 0,
          location: null,
          header: () => null,
          body: new Uint8Array(),
        };
      },
    },
  });
}

function stored(answer: WriteAnswer) {
  const item = answer.ok && answer.items[0];
  if (!item || item.kind !== "upsert" || !item.text) throw new Error("Missing saved series");
  return item;
}

const cases = PROOF_CASES.filter(
  (p) => p.name.includes("from the 31st") || p.name.includes("from 29 February"),
);
it.each(cases)("keeps the intended iCloud dates for $name", async (p) => {
  const writer = capture();
  const saved = stored(await writer.create(connection, cal, { key, event: p.draft }, signal));
  const rule = saved.event.rules[0]!.rule!;
  expect(rule.byMonthDay).toEqual([rule.freq === "MONTHLY" ? 31 : 29]);
  if (rule.freq === "YEARLY") expect(rule.byMonth).toEqual([2]);
  expect(coreDays(p, saved.text!)).toEqual(coreDays(p, caseText(p, "original")));
  expect(formatRRule(p.draft.rule!)).toBe(p.rule);
});

it("keeps the original spelling when editing an implicit iCloud series", async () => {
  const p = cases.find((p) => p.kind === "date" && p.rule === "FREQ=MONTHLY;COUNT=6")!;
  const original = "FREQ=MONTHLY;INTERVAL=1;COUNT=6";
  const text = caseText(p, "original").replace(p.rule, original);
  const target = { id: cal.id + "series.ics", text, occurrence: null, version: '"first"' };
  const writer = capture();
  const saved = stored(await writer.change(connection, cal, target, { summary: "Pottery" }, signal));
  expect(saved.event.rules[0]!.rule!.byMonthDay).toEqual([31]);
  const source = saved.event.component.properties.find((p) => p.name === "X-OHCAL-ORIGINAL-RRULE");
  expect(unescapeText(source!.value)).toBe(original);
  expect(coreDays(p, saved.text!)).toEqual(coreDays(p, text));
});

it.each(cases.filter((p) => p.kind === "date" && p.rule.includes("COUNT")))(
  "recognizes only an identical retry for $name",
  async (p) => {
    const text = caseText(p, "original");
    const id = cal.id + "series.ics";
    const target = { id, text, occurrence: null, version: '"first"', recurringSeries: true as const };
    const change = { rule: p.draft.rule };
    const writer = makeWriter({
      clock: { now: () => Date.UTC(2026, 10, 1) },
      zones: intlZones(),
      http: {
        async request(url, req) {
          if (req.method !== "REPORT") throw new Error("Unexpected write");
          const data = text.replace(
            p.rule,
            p.rule + (p.draft.rule!.freq === "MONTHLY" ? ";BYMONTHDAY=31" : ";BYMONTH=2;BYMONTHDAY=29"),
          );
          const report = `<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><response>
          <href>${new URL(id).pathname}</href><propstat><prop><getetag>"second"</getetag>
          <C:calendar-data>${data}</C:calendar-data></prop><status>HTTP/1.1 200 OK</status>
          </propstat></response></multistatus>`;
          return {
            arrived: true,
            status: 207,
            url,
            hops: 0,
            location: null,
            header: () => null,
            body: new TextEncoder().encode(report),
          };
        },
      },
    });
    const other = { rule: { ...p.draft.rule!, count: 3 } };
    expect(await writer.change(connection, cal, target, other, signal)).toMatchObject({
      reason: "version_stale",
    });
    expect((await writer.change(connection, cal, target, change, signal)).ok).toBe(true);
  },
);

it.each(["series", "day"])(
  "keeps guest scheduling fields intact for a private %s reminder",
  async (scope) => {
    const p = cases.find((p) => p.kind === "date" && p.rule === "FREQ=MONTHLY;COUNT=6")!;
    const original = "FREQ=MONTHLY;INTERVAL=1;COUNT=6";
    const guest = "ATTENDEE;PARTSTAT=ACCEPTED:urn:uuid:guest";
    const text = caseText(p, "original")
      .replace(p.rule, original)
      .replace("END:VEVENT", ["ORGANIZER:urn:uuid:host", guest, "END:VEVENT"].join("\r\n"));
    const occurrence = scope === "day" ? plainDate(2027, 3, 31) : null;
    const target = { id: cal.id + "series.ics", text, occurrence, version: '"first"' };
    const saved = stored(await capture().change(connection, cal, target, { alarms: [15] }, signal));
    expect(saved.text).toContain("RRULE:" + original);
    expect(saved.text).not.toContain("X-OHCAL-ORIGINAL-RRULE");
    expect(saved.text).toContain("BEGIN:VALARM");
    expect(saved.text!.split(guest)).toHaveLength(occurrence ? 3 : 2);
    expect(saved.text!.match(/SEQUENCE:\d+/g)?.every((line) => line === "SEQUENCE:0") ?? true).toBe(true);
    if (occurrence) expect(saved.text!.split("END:VEVENT")[0]).toBe(text.split("END:VEVENT")[0]);
  },
);
